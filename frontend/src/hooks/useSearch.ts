import { useQuery, keepPreviousData, useQueryClient } from '@tanstack/react-query';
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
    page?: number;
    sort?: string;
}

export function useSearch(initialParams: SearchParams = {}) {
    const queryClient = useQueryClient();
    const [params, setParams] = useState<SearchParams>(initialParams);
    const [debouncedParams, setDebouncedParams] = useState<SearchParams>(initialParams);
    const [isDebouncing, setIsDebouncing] = useState(false);

    // Debounce logic (300ms)
    useEffect(() => {
        setIsDebouncing(true);
        const timer = setTimeout(() => {
            setDebouncedParams(params);
            setIsDebouncing(false);
        }, 300);
        return () => clearTimeout(timer);
    }, [params]);

    const { data, isLoading, error, isFetching } = useQuery({
        queryKey: ['search', debouncedParams],
        queryFn: async ({ signal }) => {
            const { q, categoryId, categorySlug, minPrice, maxPrice, attributes, limit, page, sort } = debouncedParams;

            // Conditional threshold: 3-character minimum ONLY if q is actively provided
            if (q !== undefined && q.trim().length > 0 && q.trim().length < 3) {
                return { hits: [], totalHits: 0, totalPages: 0, currentPage: page || 1, facets: {} };
            }

            const url = new URL(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1'}/catalog/search`);
            if (q) url.searchParams.append('q', q);
            if (categoryId) url.searchParams.append('categoryId', categoryId);
            if (categorySlug) url.searchParams.append('categorySlug', categorySlug);
            if (minPrice) url.searchParams.append('minPrice', minPrice);
            if (maxPrice) url.searchParams.append('maxPrice', maxPrice);
            if (attributes) url.searchParams.append('attributes', JSON.stringify(attributes));
            if (limit) url.searchParams.append('limit', String(limit));
            if (page) url.searchParams.append('page', String(page));
            if (sort) url.searchParams.append('sort', sort);

            const res = await axios.get(url.toString(), { signal });
            return res.data;
        },
        placeholderData: keepPreviousData,
        staleTime: 60 * 1000, // 1 minute
    });

    const setPage = (page: number) => setParams(prev => ({ ...prev, page }));
    
    const setSort = (sort: string) => setParams(prev => ({ ...prev, sort, page: 1 }));
    
    const setFilter = (key: string, value: any) => setParams(prev => ({ ...prev, [key]: value, page: 1 }));
    
    const setAttribute = (attrKey: string, attrValue: string) => {
        setParams(prev => {
            const currentAttrs = prev.attributes ? { ...prev.attributes } : {};
            const currentValues = currentAttrs[attrKey] ? [...currentAttrs[attrKey]] : [];
            
            if (currentValues.includes(attrValue)) {
                currentAttrs[attrKey] = currentValues.filter(v => v !== attrValue);
                if (currentAttrs[attrKey].length === 0) delete currentAttrs[attrKey];
            } else {
                currentAttrs[attrKey] = [...currentValues, attrValue];
            }
            
            return { 
                ...prev, 
                attributes: Object.keys(currentAttrs).length > 0 ? currentAttrs : undefined, 
                page: 1 
            };
        });
    };

    const clearFilters = () => {
        setParams(prev => {
            const { q, categoryId, categorySlug } = prev;
            return { q, categoryId, categorySlug, page: 1 };
        });
    };

    return {
        params,
        setParams,
        data,
        isLoading,
        isFetching,
        isDebouncing,
        error,
        setPage,
        setSort,
        setFilter,
        setAttribute,
        clearFilters
    };
}
