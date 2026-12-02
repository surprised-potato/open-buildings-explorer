/** Census year and citation for resident counts shown in the UI (barangay_demographics.json, scripts/parse_psa_age_sex.py). */
export const POP_LABEL = 'PSA 2024';
export const POP_CITATION = 'PSA 2024 Census of Population (POPCEN, 1 July 2024)';
/** Age bands keep each barangay's 2020 CPH shape, shifted to PSA's 2024 province age distribution. */
export const AGE_CITATION = `${POP_CITATION}; age shape from the PSA 2020 Census of Population and Housing (via HDX, CC BY), shifted to PSA's 2024 household population by age`;
