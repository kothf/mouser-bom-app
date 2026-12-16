import { NextRequest, NextResponse } from 'next/server';
import { convertPartsToUsd } from '@/lib/currency/usd';
import { lcscClient, resolveLcscRequest } from '@/lib/lcsc/client';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { partNumber } = body;

    if (!partNumber || typeof partNumber !== 'string') {
      return NextResponse.json({ error: 'Missing or invalid "partNumber" in request body' }, { status: 400 });
    }

    const { mode, creds } = resolveLcscRequest(req.headers);
    const result = await lcscClient.searchByPartNumber(partNumber, mode, creds);

    return NextResponse.json({ ...result, parts: await convertPartsToUsd(result.parts) });
  } catch (error: unknown) {
    console.error('Error in /api/lcsc/search/partnumber:', error);
    return NextResponse.json({ error: (error as Error).message || 'Failed to search part number' }, { status: 500 });
  }
}
