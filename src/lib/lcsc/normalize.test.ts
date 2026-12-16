import { describe, expect, it } from 'vitest';
import { isLcscPartNumber, lcscMountingType, lcscProductList, normalizeLcscProduct } from './normalize';
import { lcscFriendlyQuery, lcscSignature } from './client';
import { partMounting } from '../mounting/mounting';
import { partVoltage } from '../voltage/voltage';
import { fitsSpec, querySpec } from '../spec/spec';

// Shape of LCSC's product data (trimmed from a real C25804 record).
const RESISTOR = {
  productCode: 'C25804',
  productModel: '0603WAF1002T5E',
  brandNameEn: 'UNI-ROYAL',
  encapStandard: '0603',
  catalogName: 'Chip Resistor - Surface Mount',
  split: 100,
  minBuyNumber: 100,
  stockNumber: 3437700,
  productIntroEn: '10kΩ ±1% 100mW 0603 Thick Film Resistor',
  pdfUrl: 'https://datasheet.lcsc.com/datasheet/pdf/x.pdf?productCode=C25804',
  productImages: ['https://assets.lcsc.com/images/lcsc/900x900/front.jpg'],
  currencyType: 'USD',
  productPriceList: [
    { ladder: 1000, productPrice: '0.0014', usdPrice: 0.0014, currencySymbol: '$' },
    { ladder: 100, productPrice: '0.0017', usdPrice: 0.0017, currencySymbol: '$' },
  ],
  paramVOList: [
    { paramNameEn: 'Power(Watts)', paramValueEn: '100mW' },
    { paramNameEn: 'Resistance', paramValueEn: '10kΩ' },
    { paramNameEn: 'Tolerance', paramValueEn: '±1%' },
  ],
};

const ELECTROLYTIC = {
  productCode: 'C160173',
  productModel: 'EWH2WM220W20OT',
  brandNameEn: 'Lelon',
  encapStandard: '插件,D12.5xL20mm',
  catalogName: 'Aluminum Electrolytic Capacitors - Leaded',
  stockNumber: 0,
  minBuyNumber: 1,
  split: 1,
  productIntroEn: '22uF 450V ±20% Aluminum Electrolytic Capacitor',
  productPriceList: [{ ladder: 1, productPrice: '1.60', currencySymbol: '¥' }],
  currencyType: 'CNY',
  paramVOList: [
    { paramNameEn: 'Capacitance', paramValueEn: '22uF' },
    { paramNameEn: 'Voltage Rated', paramValueEn: '450V' },
  ],
};

describe('normalizeLcscProduct', () => {
  it('maps LCSC fields to the app part shape', () => {
    const p = normalizeLcscProduct(RESISTOR);
    expect(p.MouserPartNumber).toBe('C25804');
    expect(p.ManufacturerPartNumber).toBe('0603WAF1002T5E');
    expect(p.Manufacturer).toBe('UNI-ROYAL');
    expect(p.AvailabilityInStock).toBe('3437700');
    expect(p.Min).toBe('100');
    expect(p.Mult).toBe('100');
    expect(p.ProductDetailUrl).toBe('https://www.lcsc.com/product-detail/C25804.html');
    expect(p.MountingType).toBe('Surface Mount');
    expect(p.SpecText).toBe('100mW 10kΩ ±1%');
    expect(p.PriceBreaks.map((b) => b.Quantity)).toEqual([100, 1000]);
    expect(p.PriceBreaks.every((b) => b.Currency === 'USD')).toBe(true);
    expect(partMounting(p)).toBe('smd');
  });

  it('keeps non-USD prices in their currency for server-side conversion', () => {
    const p = normalizeLcscProduct(ELECTROLYTIC);
    expect(p.PriceBreaks).toHaveLength(1);
    expect(p.PriceBreaks[0].Currency).toBe('CNY');
    expect(p.MountingType).toBe('Through Hole');
    expect(partMounting(p)).toBe('tht');
    expect(partVoltage(p)).toBe(450);
  });

  it('is compared by spec matching like other suppliers', () => {
    const p = normalizeLcscProduct(ELECTROLYTIC);
    expect(fitsSpec(p, querySpec('22uF 450V electrolytic Capacitor', 'Capacitor'))).toBe(true);
    expect(fitsSpec(p, querySpec('47uF 450V electrolytic Capacitor', 'Capacitor'))).toBe(false);
  });

  it('reads snake_case variants', () => {
    const p = normalizeLcscProduct({ product_code: 'C1', product_model: 'ABC', brand_name_en: 'X', stock_number: '5' });
    expect(p.MouserPartNumber).toBe('C1');
    expect(p.ManufacturerPartNumber).toBe('ABC');
    expect(p.AvailabilityInStock).toBe('5');
  });
});

describe('lcscProductList', () => {
  it('finds the list in several response shapes', () => {
    expect(lcscProductList([RESISTOR])).toHaveLength(1);
    expect(lcscProductList({ productList: [RESISTOR, ELECTROLYTIC] })).toHaveLength(2);
    expect(lcscProductList({ data: { dataList: [RESISTOR] } })).toHaveLength(1);
    expect(lcscProductList(RESISTOR)).toHaveLength(1);
    expect(lcscProductList(null)).toHaveLength(0);
  });
});

describe('lcscMountingType', () => {
  it('reads category and package', () => {
    expect(lcscMountingType('Through Hole Resistors', '')).toBe('Through Hole');
    expect(lcscMountingType('', 'SOIC-8')).toBe('Surface Mount');
    expect(lcscMountingType('', 'DIP-8')).toBe('Through Hole');
    expect(lcscMountingType('', 'Plugin,P=5mm')).toBe('Through Hole');
    expect(lcscMountingType('Multilayer Ceramic Capacitors MLCC - SMD/SMT', '')).toBe('Surface Mount');
    expect(lcscMountingType('Vacuum tubes', '')).toBeUndefined();
  });
});

describe('LCSC helpers', () => {
  it('recognises LCSC part numbers', () => {
    expect(isLcscPartNumber('C25804')).toBe(true);
    expect(isLcscPartNumber('c25804')).toBe(true);
    expect(isLcscPartNumber('CC0603KRX7R9BB104')).toBe(false);
  });

  it('writes fractional wattage the way LCSC does', () => {
    expect(lcscFriendlyQuery('470k 1/2W Resistor')).toBe('470k 500mW Resistor');
    expect(lcscFriendlyQuery('1k 1/4W')).toBe('1k 250mW');
    expect(lcscFriendlyQuery('10k 2/2W')).toBe('10k 1W');
  });

  it('signs as sha1 of key, nonce, secret and timestamp in that order', () => {
    // sha1("key=k&nonce=n&secret=s&timestamp=1")
    expect(lcscSignature('k', 'n', 's', '1')).toBe('0fd76ff4a41bae4c5249e74d8f4a2e29e836ac7f');
  });
});

describe('publicQueryVariants', () => {
  it('falls back to value words, keeping the mounting hint', async () => {
    const { publicQueryVariants } = await import('./client');
    expect(publicQueryVariants('470k 1/2W Resistor Through Hole')).toEqual([
      '470k 500mW Resistor Through Hole',
      '470k 500mW Through Hole',
      '470k 500mW',
      '470k Through Hole',
      '470k',
    ]);
    expect(publicQueryVariants('NE5532')).toEqual(['NE5532']);
  });
});

describe('choosePublicCandidates', () => {
  it('puts parts showing the asked values and kind first', async () => {
    const { choosePublicCandidates } = await import('./client');
    const found = [
      { lcsc: 1, mfr: 'IND-470K', description: '47uH ±10% Drum-core inductor Through Hole' },
      { lcsc: 2, mfr: 'R-470K', description: '470kΩ 250mW Metal Film Resistors Through Hole Resistors' },
      { lcsc: 3, mfr: 'R-47K', description: '47kΩ 250mW Metal Film Resistors Through Hole Resistors' },
    ];
    const codes = choosePublicCandidates(found, '470k 1/4W Resistor Through Hole').map((p) => p.MouserPartNumber);
    expect(codes[0]).toBe('C2');
    expect(codes).not.toContain('C3');
  });
});
