import { useQuery } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import axios from 'axios';

export interface SearchParams {
    q?: string;
    categoryId?: string;
    categorySlug?: string;
    minPrice?: string;
    maxPrice?: string;
    attributes?: Record<string, any>;
    limit?: number;
    cursor?: string;
}

export function useSearch(initialParams: SearchParams = {}) {
    const [params, setParams] = useState<SearchParams>(initialParams);
    const [debouncedParams, setDebouncedParams] = useState<SearchParams>(initialParams);

    // Debounce logic (300ms)
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedParams(params);
        }, 300);
        return () => clearTimeout(timer);
    }, [params]);

    const { data, isLoading, error, isFetching } = useQuery({
        queryKey: ['search', debouncedParams],
        queryFn: async () => {
            const { q, categoryId, categorySlug, minPrice, maxPrice, attributes, limit, cursor } = debouncedParams;

            // Conditional threshold: 3-character minimum ONLY if q is actively provided
            if (q !== undefined && q.trim().length > 0 && q.trim().length < 3) {
                return { hits: [], estimatedTotalHits: 0, nextCursor: null };
            }

            const url = new URL(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1'}/catalog/search`);
            if (q) url.searchParams.append('q', q);
            if (categoryId) url.searchParams.append('categoryId', categoryId);
            if (categorySlug) url.searchParams.append('categorySlug', categorySlug);
            if (minPrice) url.searchParams.append('minPrice', minPrice);
            if (maxPrice) url.searchParams.append('maxPrice', maxPrice);
            if (attributes) url.searchParams.append('attributes', JSON.stringify(attributes));
            if (limit) url.searchParams.append('limit', String(limit));
            if (cursor) url.searchParams.append('cursor', cursor);

            const res = await axios.get(url.toString());
            return res.data;
        },
        staleTime: 60 * 1000, // 1 minute
    });

    return {
        params,
        setParams,
        data,
        isLoading,
        isFetching,
        error
    };
}
