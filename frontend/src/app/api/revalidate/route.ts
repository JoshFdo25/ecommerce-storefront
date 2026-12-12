import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';

export async function POST(request: NextRequest) {
    try {
        const secret = request.headers.get('Authorization')?.replace('Bearer ', '');

        if (secret !== process.env.REVALIDATION_SECRET) {
            return NextResponse.json({ message: 'Invalid revalidation secret' }, { status: 401 });
        }

        const body = await request.json();
        const tags = body.tags;

        if (!tags || !Array.isArray(tags) || tags.length === 0) {
            return NextResponse.json({ message: 'Missing tags array' }, { status: 400 });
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
