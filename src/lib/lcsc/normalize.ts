import type { MouserPart, MouserPriceBreak } from '../mouser/types';
import type { LcscParam, LcscPriceBreak, LcscProduct } from './types';

const PRODUCT_URL = 'https://www.lcsc.com/product-detail/';

/** First non-empty value among a product's possible field names. */
function pick(product: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    const v = product[name];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function str(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/[^0-9.eE-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function formatPrice(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 5,
    }).format(value);
  } catch {
    return value.toFixed(value < 1 ? 5 : 2);
  }
}

const SYMBOL_CURRENCY: Record<string, string> = { $: 'USD', 'US$': 'USD', '€': 'EUR', '¥': 'CNY', 'HK$': 'HKD' };

/**
 * Price breaks in USD where LCSC gives a USD price, otherwise in the
 * currency LCSC reports (the server converts those with live rates).
 */
function priceBreaks(product: LcscProduct, requestedCurrency: string): MouserPriceBreak[] {
  const list = pick(product, 'productPriceList', 'priceList', 'prices', 'price_list') as LcscPriceBreak[] | undefined;
  if (!Array.isArray(list)) return [];

  const productCurrency =
    str(pick(product, 'currencyType', 'currency', 'currencyCode')).toUpperCase() ||
    SYMBOL_CURRENCY[str(pick(product, 'currencySymbol'))] ||
    requestedCurrency;

  return list
    .map((b): MouserPriceBreak | null => {
      const qty = num(pick(b as Record<string, unknown>, 'ladder', 'quantity', 'qty', 'startQty', 'start_qty'));
      const usd = num(b.usdPrice);
      if (qty <= 0) return null;
      if (usd > 0) return { Quantity: qty, Price: formatPrice(usd, 'USD'), Currency: 'USD' };
      const price = num(pick(b as Record<string, unknown>, 'productPrice', 'currencyPrice', 'price'));
      if (!(price > 0)) return null;
      const currency =
        str(b.currency).toUpperCase() || SYMBOL_CURRENCY[str(b.currencySymbol)] || productCurrency || 'USD';
      return { Quantity: qty, Price: formatPrice(price, currency), Currency: currency };
    })
    .filter((b): b is MouserPriceBreak => b !== null)
    .sort((a, b) => a.Quantity - b.Quantity);
}

function params(product: LcscProduct): { name: string; value: string }[] {
  const list = pick(product, 'paramVOList', 'paramList', 'params', 'attributes') as LcscParam[] | undefined;
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => ({
      name: str(p.paramNameEn || p.paramName),
      value: str(p.paramValueEn || p.paramValue),
    }))
    .filter((p) => p.name && p.value && p.value !== '-');
}

const SMD_PACKAGE =
  /^(0[1-9]0[1-9]|1[0-9]{3}|2[0-9]{3}|smd|sot|soic|sop|ssop|tssop|msop|qfn|dfn|lqfp|tqfp|qfp|bga|sod|sma|smb|smc|do-214|to-252|to-263|to-277|d-?pak|powerpak|case-[a-z]\b|lga|wlcsp|csp)/i;
const THT_PACKAGE = /^(插件|through[\s-]*hole|plugin|th\b|dip|pdip|to-92|to-220|to-247|to-3p|axial|radial|sip|zip|do-41|do-15|do-35|do-201)/i;

/**
 * LCSC reports mounting in the category ("Chip Resistor - Surface Mount",
 * "Through Hole Resistors") and the package ("0603", "Plugin,P=5mm",
 * "SMD,D6.3xL5.4mm"). Returns "Surface Mount", "Through Hole" or undefined.
 */
export function lcscMountingType(category: string, pkg: string): string | undefined {
  if (/surface mount|\bsmd\b|\bsmt\b/i.test(category)) return 'Surface Mount';
  if (/through hole|\bleaded\b|\bplugin\b|插件/i.test(category)) return 'Through Hole';
  const p = pkg.trim();
  if (!p) return undefined;
  if (THT_PACKAGE.test(p)) return 'Through Hole';
  if (SMD_PACKAGE.test(p)) return 'Surface Mount';
  return undefined;
}

/**
 * Convert an LCSC product into the app's supplier-neutral part shape.
 * `MouserPartNumber` carries the distributor's own part number, here the
 * LCSC part number ("C25804"), so the BOM grid and exports work unchanged.
 */
export function normalizeLcscProduct(product: LcscProduct, requestedCurrency: string = 'USD'): MouserPart {
  const code = str(pick(product, 'productCode', 'product_code', 'lcscPartNumber', 'lcsc_part_number', 'productNumber'));
  const mpn = str(pick(product, 'productModel', 'product_model', 'mpn', 'manufacturerPartNumber'));
  const manufacturer = str(pick(product, 'brandNameEn', 'brand_name_en', 'brandName', 'manufacturer'));
  const pkg = str(pick(product, 'encapStandard', 'encap_standard', 'package'));
  const category = str(pick(product, 'catalogName', 'catalog_name', 'categoryName', 'parentCatalogName'));
  const stock = num(pick(product, 'stockNumber', 'stock_number', 'stock', 'quantity'));
  const moq = num(pick(product, 'minBuyNumber', 'min_buy_number', 'minOrderQty', 'moq')) || 1;
  const mult = num(pick(product, 'split', 'orderMultiple', 'multiple')) || 1;
  const datasheet = str(pick(product, 'pdfUrl', 'pdf_url', 'datasheetUrl', 'datasheet'));
  const images = pick(product, 'productImages', 'product_images', 'images');
  const image = Array.isArray(images) ? str(images[0]) : str(pick(product, 'productImageUrl', 'image'));
  const intro = str(pick(product, 'productIntroEn', 'productDescEn', 'productNameEn', 'description', 'product_intro_en'));
  const description = pkg && intro && !intro.includes(pkg) ? `${intro} (${pkg})` : intro || pkg;

  const paramList = params(product);
  const findParam = (pattern: RegExp) => paramList.find((p) => pattern.test(p.name))?.value;
  const voltageRating = findParam(/^voltage\s*(rated|rating)|^rated voltage|^voltage\s*-\s*rated/i);
  const specText = paramList
    .filter((p) => /^(capacitance|resistance|power\s*\(watts\)|power|tolerance)$/i.test(p.name))
    .map((p) => p.value)
    .join(' ');

  const preSale = product.isPreSale === true;
  const lifecycle = str(pick(product, 'productCycle', 'lifecycle'));

  return {
    MouserPartNumber: code,
    ManufacturerPartNumber: mpn,
    Manufacturer: manufacturer,
    Description: description,
    Availability: `${stock} In Stock`,
    AvailabilityInStock: String(stock),
    FactoryStock: '0',
    DataSheetUrl: datasheet ? (datasheet.startsWith('//') ? `https:${datasheet}` : datasheet) : undefined,
    ProductDetailUrl: code ? `${PRODUCT_URL}${encodeURIComponent(code)}.html` : '',
    ImagePath: image ? (image.startsWith('//') ? `https:${image}` : image) : undefined,
    Category: category || undefined,
    MountingType: lcscMountingType(category, pkg),
    VoltageRating: voltageRating || undefined,
    SpecText: specText || undefined,
    LifecycleStatus: preSale ? 'Pre-order' : lifecycle && lifecycle !== 'normal' ? lifecycle : undefined,
    Min: String(moq),
    Mult: String(mult),
    PriceBreaks: priceBreaks(product, requestedCurrency),
  };
}

/** The product list inside an LCSC search response, whatever it is called. */
export function lcscProductList(result: unknown): LcscProduct[] {
  if (Array.isArray(result)) return result as LcscProduct[];
  if (!result || typeof result !== 'object') return [];
  const r = result as Record<string, unknown>;
  for (const key of ['productList', 'product_list', 'dataList', 'data_list', 'list', 'records', 'products', 'data']) {
    const v = r[key];
    if (Array.isArray(v)) return v as LcscProduct[];
    if (v && typeof v === 'object') {
      const nested = lcscProductList(v);
      if (nested.length > 0) return nested;
    }
  }
  // A single product object.
  if (r.productCode || r.product_code || r.productModel) return [r as LcscProduct];
  return [];
}

/** The total result count of an LCSC search response, if it gives one. */
export function lcscTotal(result: unknown, fallback: number): number {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return fallback;
  const r = result as Record<string, unknown>;
  const total = num(r.total ?? r.totalCount ?? r.total_count ?? r.totalRow);
  return total > 0 ? total : fallback;
}

/** An LCSC part number: "C" followed by digits ("C25804"). */
export function isLcscPartNumber(value: string): boolean {
  return /^C\d{1,9}$/i.test((value || '').trim());
}
