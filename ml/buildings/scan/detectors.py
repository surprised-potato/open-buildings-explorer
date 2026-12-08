"""Building segmentation models.

`OnnxSegDetector` runs a Deepness-style ONNX segmentation model (the format of the Deepness QGIS plugin's
Model ZOO). Deepness stores its settings as ONNX metadata, each value a JSON string:

    model_type            "Segmentor"
    class_names           {"0": "background", "1": "building"}
    resolution            cm per pixel the model was trained at
    tiles_size            input tile edge in pixels
    tiles_overlap         overlap between tiles, percent
    seg_thresh            probability threshold
    standardization_mean / standardization_std   per-channel, applied after scaling to 0..1

Anything missing falls back to the constructor arguments (CLI flags).
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np


class Detector(Protocol):
    name: str
    m_per_px: float  # ground resolution the model expects
    tile_px: int  # model input edge
    overlap_frac: float
    threshold: float

    def predict(self, rgb: np.ndarray) -> np.ndarray:
        """RGB uint8 (tile_px, tile_px, 3) -> building probability float32 (tile_px, tile_px)."""
        ...


def _meta_value(meta: dict[str, str], key: str) -> Any:
    raw = meta.get(key)
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return raw


def _preload_cuda_libs() -> None:
    """Make the CUDA/cuDNN wheels that torch already pulled in visible to onnxruntime."""
    try:
        import onnxruntime as ort

        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls()
    except Exception:
        pass


class OnnxSegDetector:
    def __init__(
        self,
        model_path: Path,
        *,
        gpu: int | None = 0,
        resolution_cm: float | None = None,
        tile_px: int | None = None,
        overlap_pct: float | None = None,
        threshold: float | None = None,
        building_class: str | int | None = None,
    ) -> None:
        import onnxruntime as ort

        self.path = Path(model_path)
        if not self.path.exists():
            raise FileNotFoundError(
                f"Model not found: {self.path}. See ml/buildings/scan/README.md for downloading a Deepness model."
            )
        self.name = self.path.resolve().stem  # the real file, not the buildings.onnx symlink

        providers: list[Any] = ["CPUExecutionProvider"]
        if gpu is not None and gpu >= 0 and "CUDAExecutionProvider" in ort.get_available_providers():
            _preload_cuda_libs()
            providers = [("CUDAExecutionProvider", {"device_id": int(gpu)}), "CPUExecutionProvider"]
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, min(4, (os.cpu_count() or 4) // 4))
        self.session = ort.InferenceSession(str(self.path), sess_options=opts, providers=providers)
        self.providers = self.session.get_providers()

        meta = dict(self.session.get_modelmeta().custom_metadata_map or {})
        self.metadata = {k: _meta_value(meta, k) for k in meta}

        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        shape = list(inp.shape)
        # NCHW (Deepness) or NHWC; static spatial dims win over metadata.
        self.channels_last = len(shape) == 4 and shape[-1] == 3 and shape[1] != 3
        h_dim = shape[1] if self.channels_last else (shape[2] if len(shape) == 4 else None)
        static_px = h_dim if isinstance(h_dim, int) and h_dim > 0 else None

        res_cm = resolution_cm or self.metadata.get("resolution")
        if not res_cm:
            raise ValueError(f"{self.path.name} has no 'resolution' metadata: pass --resolution-cm")
        self.m_per_px = float(res_cm) / 100.0
        self.tile_px = int(static_px or tile_px or self.metadata.get("tiles_size") or 512)
        ov = overlap_pct if overlap_pct is not None else self.metadata.get("tiles_overlap")
        self.overlap_frac = float(ov if ov is not None else 15) / 100.0
        th = threshold if threshold is not None else self.metadata.get("seg_thresh")
        self.threshold = float(th if th is not None else 0.5)

        mean = self.metadata.get("standardization_mean")
        std = self.metadata.get("standardization_std")
        self.mean = np.asarray(mean, dtype=np.float32).reshape(1, 1, 3) if mean else None
        self.std = np.asarray(std, dtype=np.float32).reshape(1, 1, 3) if std else None

        self.class_names = self.metadata.get("class_names") or {}
        self.class_index = self._resolve_class(building_class)

    def _resolve_class(self, building_class: str | int | None) -> int | None:
        if building_class is not None and str(building_class).isdigit():
            return int(building_class)
        names = self.class_names
        if isinstance(names, list):
            names = {str(i): n for i, n in enumerate(names)}
        wanted = str(building_class).lower() if building_class else "build"
        for k, v in (names or {}).items():
            if wanted in str(v).lower():
                return int(k)
        return None  # decided from the output shape

    def describe(self) -> str:
        return (
            f"{self.name}: {self.m_per_px * 100:.0f} cm/px, {self.tile_px}px tiles, "
            f"{self.overlap_frac * 100:.0f}% overlap, thresh {self.threshold:.2f}, class {self.class_index}, "
            f"{self.providers[0]}"
        )

    def predict(self, rgb: np.ndarray) -> np.ndarray:
        if rgb.shape[0] != self.tile_px or rgb.shape[1] != self.tile_px:
            rgb = cv2.resize(rgb, (self.tile_px, self.tile_px), interpolation=cv2.INTER_AREA)
        x = rgb.astype(np.float32) / 255.0
        if self.mean is not None:
            x = x - self.mean
        if self.std is not None:
            x = x / self.std
        x = x[None] if self.channels_last else np.transpose(x, (2, 0, 1))[None]
        out = self.session.run(None, {self.input_name: np.ascontiguousarray(x)})[0]
        out = np.asarray(out, dtype=np.float32)
        if out.ndim == 4:
            out = out[0]
        if out.ndim == 3:
            # (C, H, W), or (H, W, C) for channels-last models
            if out.shape[0] > 16 and out.shape[-1] <= 16:
                out = np.transpose(out, (2, 0, 1))
            if out.shape[0] == 1:
                prob = out[0]
            else:
                idx = self.class_index if self.class_index is not None else 1
                if out.min() < 0 or out.max() > 1.0 + 1e-3:  # logits -> softmax
                    e = np.exp(out - out.max(axis=0, keepdims=True))
                    out = e / e.sum(axis=0, keepdims=True)
                prob = out[min(idx, out.shape[0] - 1)]
        else:
            prob = out
        if prob.min() < 0 or prob.max() > 1.0 + 1e-3:  # single-channel logits
            prob = 1.0 / (1.0 + np.exp(-prob))
        return prob.astype(np.float32)


class YoloSegDetector:
    """A fine-tuned Ultralytics YOLO-seg model (ml/buildings/finetune). One polygon per building.

    Settings come from the model card next to the weights (<run>.json, written by the trainer): the
    ground resolution and chip size it was trained at.
    """

    def __init__(self, model_path: Path, *, gpu: int | None = 0, threshold: float | None = None) -> None:
        import torch
        from ultralytics import YOLO

        self.path = Path(model_path)
        if not self.path.exists():
            raise FileNotFoundError(f"Model not found: {self.path}")
        self.name = self.path.resolve().stem
        card_path = self.path.with_suffix(".json")
        self.card = json.loads(card_path.read_text(encoding="utf-8")) if card_path.exists() else {}
        self.m_per_px = float(self.card.get("m_per_px", 0.2937))  # zoom 19 at Negros latitude
        self.tile_px = int(self.card.get("tile_px", 640))
        self.overlap_frac = float(self.card.get("overlap_frac", 0.15))
        self.threshold = float(threshold if threshold is not None else self.card.get("conf", 0.25))
        use_gpu = gpu is not None and gpu >= 0 and torch.cuda.is_available()
        self.device = f"cuda:{gpu}" if use_gpu else "cpu"
        self.half = False  # fp16 gave NaN outputs during training validation on these GPUs
        self.model = YOLO(str(self.path), task="segment")
        self.providers = [self.device]

    def describe(self) -> str:
        return (
            f"{self.name}: YOLO-seg, {self.m_per_px * 100:.0f} cm/px, {self.tile_px}px tiles, "
            f"{self.overlap_frac * 100:.0f}% overlap, conf {self.threshold:.2f}, {self.device}"
        )

    def predict_instances(self, rgb: np.ndarray) -> list[tuple[Any, float]]:
        """RGB uint8 window -> [(polygon in the window's pixel coordinates, confidence)]."""
        from shapely.geometry import Polygon

        bgr = np.ascontiguousarray(rgb[:, :, ::-1])  # Ultralytics treats arrays as OpenCV BGR
        res = self.model.predict(bgr, imgsz=self.tile_px, conf=self.threshold, device=self.device,
                                 half=self.half, retina_masks=True, verbose=False)[0]
        if res.masks is None:
            return []
        out = []
        for xy, conf in zip(res.masks.xy, res.boxes.conf.tolist()):
            if len(xy) < 3:
                continue
            poly = Polygon(xy)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if poly.geom_type == "MultiPolygon":
                poly = max(poly.geoms, key=lambda g: g.area)
            if not poly.is_empty and poly.area > 0:
                out.append((poly, float(conf)))
        return out

    def predict(self, rgb: np.ndarray) -> np.ndarray:
        """Building probability mask (instances rasterized with their confidence), for mask-based callers."""
        h, w = rgb.shape[:2]
        prob = np.zeros((h, w), np.float32)
        for poly, conf in self.predict_instances(rgb):
            pts = np.asarray(poly.exterior.coords, dtype=np.int32)
            layer = np.zeros((h, w), np.uint8)
            cv2.fillPoly(layer, [pts], 1)
            prob = np.maximum(prob, layer * conf)
        return prob


def make_detector(model_path: Path, *, gpu: int | None = 0, threshold: float | None = None, **onnx_kwargs: Any):
    """ONNX (Deepness-style semantic) or .pt (fine-tuned YOLO-seg), by file type."""
    path = Path(model_path)
    if path.suffix == ".pt":
        return YoloSegDetector(path, gpu=gpu, threshold=threshold)
    return OnnxSegDetector(path, gpu=gpu, threshold=threshold, **onnx_kwargs)
