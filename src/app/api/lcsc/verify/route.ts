import { NextRequest, NextResponse } from 'next/server';
import { lcscClient, resolveLcscRequest } from '@/lib/lcsc/client';

/** Checks that LCSC answers in the chosen mode (with the key and secret sent in the headers). */
export async function POST(req: NextRequest) {
  try {
    const { mode, creds } = resolveLcscRequest(req.headers);
    return NextResponse.json(await lcscClient.verify(mode, creds));
  } catch (error: unknown) {
    return NextResponse.json(
      { valid: false, message: (error as Error).message || 'Verification failed' },
      { status: 500 }
    );
  }
}
