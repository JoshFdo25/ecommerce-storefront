import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

interface AdminProduct {
    id: string;
    name: string;
    slug: string;
    price: number;
    stockQuantity: number;
    images: string[];
    categoryId: string | null;
    categoryName: string | null;
    isActive: boolean;
    createdAt: string;
}

interface AdminProductsResponse {
    products: AdminProduct[];
    total: number;
    page: number;
    totalPages: number;
}

export function useAdminProducts(page: number, limit: number, search: string, sort: string = 'createdAt', order: string = 'desc') {
    return useQuery<AdminProductsResponse>({
        queryKey: ['adminProducts', page, limit, search, sort, order],
        queryFn: async () => {
            const res = await apiClient.get('/catalog/admin/products', {
                params: {
                    page,
                    limit,
                    search,
                    sort,
                    order
                }
            });
            return res.data;
        },
    });
}
