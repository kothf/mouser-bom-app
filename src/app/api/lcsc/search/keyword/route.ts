import { NextRequest, NextResponse } from 'next/server';
import { convertPartsToUsd } from '@/lib/currency/usd';
import { lcscClient, resolveLcscRequest } from '@/lib/lcsc/client';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { keyword, records, inStockOnly } = body;

    if (!keyword || typeof keyword !== 'string') {
      return NextResponse.json({ error: 'Missing or invalid "keyword" in request body' }, { status: 400 });
    }

    const { mode, creds } = resolveLcscRequest(req.headers);
    const { parts, totalResults, error } = await lcscClient.searchByKeyword(
      keyword,
      mode,
      creds,
      Number(records) || 20,
      inStockOnly === true
    );

    return NextResponse.json({ parts: await convertPartsToUsd(parts), totalResults, error });
  } catch (error: unknown) {
    console.error('Error in /api/lcsc/search/keyword:', error);
    return NextResponse.json({ error: (error as Error).message || 'Failed to search keyword' }, { status: 500 });
  }
}
