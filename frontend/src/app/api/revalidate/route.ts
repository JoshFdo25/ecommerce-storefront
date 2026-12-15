import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';

function timingSafeSecretMatch(provided: string, expected: string): boolean {
    const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
    const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export async function POST(request: NextRequest) {
    try {
        const expectedSecret = process.env.REVALIDATION_SECRET?.trim();
        if (!expectedSecret) {
            console.error('[Revalidate] REVALIDATION_SECRET is not configured');
            return NextResponse.json({ message: 'Revalidation service is not configured' }, { status: 503 });
        }

        const authHeader = request.headers.get('Authorization') || '';
        if (!authHeader.startsWith('Bearer ')) {
            return NextResponse.json({ message: 'Invalid revalidation secret' }, { status: 401 });
        }

        const providedSecret = authHeader.slice('Bearer '.length);
        if (!providedSecret || !timingSafeSecretMatch(providedSecret, expectedSecret)) {
            return NextResponse.json({ message: 'Invalid revalidation secret' }, { status: 401 });
        }

        const body = await request.json();
        const tags = body?.tags;

        if (
            !Array.isArray(tags) ||
            tags.length === 0 ||
            !tags.every((tag) => typeof tag === 'string' && tag.trim().length > 0)
        ) {
            return NextResponse.json({ message: 'Missing or invalid tags array' }, { status: 400 });
        }

        for (const tag of tags) {
            // @ts-ignore - Next.js 15+ supports second argument, older typings might complain but we need to silence the warning
            revalidateTag(tag, 'max');
        }

        return NextResponse.json({ revalidated: true, now: Date.now(), tags });
    } catch (error) {
        console.error('Revalidation error:', error);
        return NextResponse.json({ message: 'Error revalidating' }, { status: 500 });
    }
}
