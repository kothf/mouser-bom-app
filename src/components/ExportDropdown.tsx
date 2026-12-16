'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Download, FileSpreadsheet, FileText, Copy, Check, ChevronDown, Upload } from 'lucide-react';
import { useBomStore } from '@/store/bom-store';
import { exportBomToExcel, exportBomToCsv, exportBomForSupplierUpload } from '@/lib/export/excel-export';
import { SUPPLIER_LABELS } from '@/lib/supplier';
import { FloatingPanel } from './FloatingPanel';

export function ExportDropdown() {
  const { supplier, items } = useBomStore();
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (dropdownRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  if (items.length === 0) return null;

  const label = SUPPLIER_LABELS[supplier];
  const uploadTool =
    supplier === 'digikey' ? 'DigiKey BOM Manager' : supplier === 'lcsc' ? 'LCSC BOM Tool' : 'Mouser BOM Tool';

  const handleSupplierUpload = () => {
    const count = exportBomForSupplierUpload(items, supplier);
    if (count === 0) {
      alert(`No lines with a part number yet. Look the BOM up on ${label} first.`);
    }
    setIsOpen(false);
  };

  const handleCopyTsv = () => {
    const header = 'Line\tDesignator\tPart Number\tQty\tUnit Price\tExtended Price\tStatus\n';
    const lines = items
      .map(
        (it) =>
          `${it.lineNumber}\t${it.designator}\t${it.rawPartNumber}\t${it.requestedQty}\t${it.unitPrice.toFixed(
            4
          )}\t${it.extendedPrice.toFixed(2)}\t${it.status}`
      )
      .join('\n');

    navigator.clipboard.writeText(header + lines);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setIsOpen(false);
    }, 2000);
  };

  return (
    <div className="relative inline-block text-left" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold shadow-sm transition"
      >
        <Download className="w-4 h-4 text-blue-400" />
        <span>Download Enriched BOM</span>
        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
      </button>

      <FloatingPanel
        anchorRef={dropdownRef}
        panelRef={menuRef}
        open={isOpen}
        align="end"
        className="w-56 rounded-xl shadow-2xl bg-slate-900 border border-slate-700 divide-y divide-slate-800 focus:outline-none animate-in fade-in"
      >
        <div className="p-1">
          <button
            onClick={handleSupplierUpload}
            className="group flex items-center gap-2.5 w-full px-3 py-2 text-xs text-slate-200 hover:bg-blue-600 hover:text-white rounded-lg transition"
          >
            <Upload className="w-4 h-4 text-cyan-400 group-hover:text-white" />
            <div className="text-left">
              <p className="font-medium">{label} BOM Upload (.csv)</p>
              <p className="text-[10px] text-slate-400 group-hover:text-blue-100">
                Columns for the {uploadTool}
              </p>
            </div>
          </button>
        </div>

        <div className="p-1">
          <button
            onClick={() => {
              exportBomToExcel(items, supplier);
              setIsOpen(false);
            }}
            className="group flex items-center gap-2.5 w-full px-3 py-2 text-xs text-slate-200 hover:bg-blue-600 hover:text-white rounded-lg transition"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-400 group-hover:text-white" />
            <div className="text-left">
              <p className="font-medium">Excel Spreadsheet (.xlsx)</p>
              <p className="text-[10px] text-slate-400 group-hover:text-blue-100">
                Full formatting, links & pricing
              </p>
            </div>
          </button>

          <button
            onClick={() => {
              exportBomToCsv(items, supplier);
              setIsOpen(false);
            }}
            className="group flex items-center gap-2.5 w-full px-3 py-2 text-xs text-slate-200 hover:bg-blue-600 hover:text-white rounded-lg transition"
          >
            <FileText className="w-4 h-4 text-blue-400 group-hover:text-white" />
            <div className="text-left">
              <p className="font-medium">CSV File (.csv)</p>
              <p className="text-[10px] text-slate-400 group-hover:text-blue-100">
                Standard comma-separated format
              </p>
            </div>
          </button>
        </div>

        <div className="p-1">
          <button
            onClick={handleCopyTsv}
            className="group flex items-center gap-2.5 w-full px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg transition"
          >
            {copied ? (
              <Check className="w-4 h-4 text-emerald-400" />
            ) : (
              <Copy className="w-4 h-4 text-slate-400" />
            )}
            <div className="text-left">
              <p className="font-medium">{copied ? 'Copied to Clipboard!' : 'Copy as TSV Text'}</p>
              <p className="text-[10px] text-slate-500">Paste directly into Google Sheets</p>
            </div>
          </button>
        </div>
      </FloatingPanel>
    </div>
  );
}
