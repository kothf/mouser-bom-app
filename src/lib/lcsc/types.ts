/**
 * LCSC official API types (subset used by this app).
 * https://www.lcsc.com/docs/openapi/index.html
 *
 * LCSC does not publish response schemas, so every field is optional and the
 * normalizer reads both the camelCase names LCSC's own site uses and
 * snake_case variants.
 */

/**
 * How LCSC is searched: "public" needs no key (unofficial, may break);
 * "official" uses the LCSC API key and secret that LCSC issues on request.
 */
export type LcscMode = 'official' | 'public';

export function isLcscMode(value: unknown): value is LcscMode {
  return value === 'official' || value === 'public';
}

export interface LcscCredentials {
  key: string;
  secret: string;
}

export interface LcscPriceBreak {
  ladder?: number | string;
  productPrice?: number | string;
  usdPrice?: number | string;
  currencyPrice?: number | string;
  price?: number | string;
  currencySymbol?: string;
  currency?: string;
}

export interface LcscParam {
  paramNameEn?: string;
  paramValueEn?: string;
  paramName?: string;
  paramValue?: string;
}

export type LcscProduct = Record<string, unknown> & {
  productCode?: string;
  productModel?: string;
  brandNameEn?: string;
  encapStandard?: string;
  productPriceList?: LcscPriceBreak[];
  stockNumber?: number | string;
  minBuyNumber?: number | string;
  split?: number | string;
  pdfUrl?: string;
  productImages?: string[];
  productIntroEn?: string;
  productDescEn?: string;
  productNameEn?: string;
  catalogName?: string;
  parentCatalogName?: string;
  paramVOList?: LcscParam[];
  currencyType?: string;
  isPreSale?: boolean;
  productCycle?: string;
};

export interface LcscEnvelope<T = unknown> {
  success?: boolean;
  code?: number;
  message?: string;
  msg?: string;
  result?: T;
}
