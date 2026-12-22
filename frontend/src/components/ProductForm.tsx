'use client';

import { Fragment, useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { ImageUploader, MixedImage } from './ImageUploader';
import { Plus, Trash2, AlertTriangle } from 'lucide-react';
import dynamic from 'next/dynamic';
import 'react-quill-new/dist/quill.snow.css';
import { useQueryClient } from '@tanstack/react-query';

const ReactQuill = dynamic(() => import('react-quill-new'), { ssr: false });

interface Category {
    id: string;
    name: string;
    parentId: string | null;
    attributeTemplate?: string[];
    displayOrder?: number;
    isActive?: boolean;
    effectivelyActive?: boolean;
    subcategoryCount?: number;
}

interface Attribute {
    key: string;
    value: string;
}

interface ProductInitialData {
    id?: string;
    name?: string;
    slug?: string;
    price?: number;
    stockQuantity?: number;
    maxPerOrder?: number | null;
    categoryId?: string | null;
    description?: string | null;
    attributes?: Record<string, string | string[] | number | boolean> | null;
    images?: MixedImage[] | null;
}

interface ProductFormProps {
    initialData?: ProductInitialData;
    isEdit?: boolean;
}

export function ProductForm({ initialData, isEdit }: ProductFormProps) {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [categories, setCategories] = useState<Category[]>([]);
    const [saving, setSaving] = useState(false);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

    const [formData, setFormData] = useState({
        name: initialData?.name || '',
        slug: initialData?.slug || '',
        price: initialData?.price ? (initialData.price / 100).toString() : '',
        stockQuantity: initialData?.stockQuantity?.toString() || '0',
        maxPerOrder: initialData?.maxPerOrder?.toString() || '',
        categoryId: initialData?.categoryId || '',
        description: initialData?.description || ''
    });

    const [attributes, setAttributes] = useState<Attribute[]>(() => {
        if (!initialData?.attributes) return [];
        const attrs: Attribute[] = [];
        Object.entries(initialData.attributes).forEach(([key, value]) => {
            if (Array.isArray(value)) {
                // Recombine arrays into a single comma-separated string for easy editing
                attrs.push({ key, value: value.join(', ') });
            } else {
                attrs.push({ key, value: String(value) });
            }
        });
        return attrs;
    });

    const [images, setImages] = useState<MixedImage[]>(initialData?.images || []);

    const [categoryFacetsState, setCategoryFacetsState] = useState<{
        categoryId: string;
        facets: Record<string, string[]>;
    }>({ categoryId: '', facets: {} });

    const categoryFacets =
        formData.categoryId && categoryFacetsState.categoryId === formData.categoryId
            ? categoryFacetsState.facets
            : {};

    useEffect(() => {
        let cancelled = false;
        apiClient
            .get('/catalog/admin/categories')
            .then((res) => {
                if (!cancelled) setCategories(Array.isArray(res.data) ? res.data : []);
            })
            .catch(() => {
                apiClient
                    .get('/catalog/categories')
                    .then((res) => {
                        if (!cancelled) setCategories(Array.isArray(res.data) ? res.data : []);
                    })
                    .catch(() => {});
            });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const targetCategoryId = formData.categoryId;
        if (!targetCategoryId) {
            return;
        }
        let cancelled = false;
        apiClient.get(`/catalog/search?categoryId=${targetCategoryId}&limit=1`)
            .then(res => {
                if (!cancelled) {
                    setCategoryFacetsState({
                        categoryId: targetCategoryId,
                        facets: res.data?.facets || {},
                    });
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setCategoryFacetsState({ categoryId: targetCategoryId, facets: {} });
                }
            });
        return () => {
            cancelled = true;
        };
    }, [formData.categoryId]);

    const { categoryById, groupedHierarchy } = useMemo(() => {
        const sortByOrderThenName = (a: Category, b: Category) => {
            const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
            if (orderDiff !== 0) return orderDiff;
            return a.name.localeCompare(b.name);
        };

        const map = new Map(categories.map((c) => [c.id, c]));
        const roots = categories.filter((c) => !c.parentId).sort(sortByOrderThenName);
        const childrenMap = new Map<string, Category[]>();

        for (const cat of categories) {
            if (cat.parentId) {
                const list = childrenMap.get(cat.parentId) || [];
                list.push(cat);
                childrenMap.set(cat.parentId, list);
            }
        }
        for (const [key, list] of childrenMap.entries()) {
            childrenMap.set(key, list.sort(sortByOrderThenName));
        }

        const groups = roots.map((root) => ({
            root,
            subcategories: childrenMap.get(root.id) || [],
        }));

        return { categoryById: map, groupedHierarchy: groups };
    }, [categories]);

    const selectedCategory = formData.categoryId ? categoryById.get(formData.categoryId) : undefined;
    const selectedCategoryParent = selectedCategory?.parentId
        ? categoryById.get(selectedCategory.parentId)
        : undefined;
    const isLegacyParentWithChildrenSelected = Boolean(
        selectedCategory &&
        !selectedCategory.parentId &&
        groupedHierarchy.some((g) => g.root.id === selectedCategory.id && g.subcategories.length > 0)
    );

    const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const name = e.target.value;
        if (!isEdit) {
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
            setFormData({ ...formData, name, slug });
        } else {
            setFormData({ ...formData, name });
        }
    };

    const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const slug = e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        setFormData({ ...formData, slug });
    };

    const handleCategoryChange = (categoryId: string | null) => {
        if (!categoryId) return;
        setFormData(prev => ({ ...prev, categoryId }));

        const category = categoryById.get(categoryId);
        const parentCategory = category?.parentId ? categoryById.get(category.parentId) : undefined;
        // Inherit parent department's attribute template when a subcategory has no template of its own
        const effectiveTemplate =
            category?.attributeTemplate && category.attributeTemplate.length > 0
                ? category.attributeTemplate
                : parentCategory?.attributeTemplate && parentCategory.attributeTemplate.length > 0
                    ? parentCategory.attributeTemplate
                    : [];

        if (effectiveTemplate.length > 0) {
            setAttributes(prev => {
                const newAttrs = [...prev];
                effectiveTemplate.forEach(templateKey => {
                    if (!newAttrs.some(a => a.key.toLowerCase() === templateKey.toLowerCase())) {
                        newAttrs.push({ key: templateKey, value: '' });
                    }
                });
                return newAttrs;
            });
        }
    };

    const addAttribute = () => setAttributes([...attributes, { key: '', value: '' }]);
    const updateAttribute = (idx: number, field: 'key' | 'value', val: string) => {
        const newAttrs = [...attributes];
        newAttrs[idx][field] = val;
        setAttributes(newAttrs);
    };
    const removeAttribute = (idx: number) => {
        setAttributes(attributes.filter((_, i) => i !== idx));
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setFieldErrors({});

        try {
            const submitData = new FormData();
            submitData.append('name', formData.name);
            submitData.append('slug', formData.slug);
            submitData.append('price', (parseFloat(formData.price) * 100).toString());
            submitData.append('stockQuantity', formData.stockQuantity);
            
            if (formData.maxPerOrder && parseInt(formData.maxPerOrder) > 0) {
                submitData.append('maxPerOrder', formData.maxPerOrder);
            }

            if (formData.categoryId) {
                submitData.append('categoryId', formData.categoryId);
            }
            if (formData.description) {
                submitData.append('description', formData.description);
            }

            // Attributes
            if (attributes.length > 0) {
                const attrsObj: Record<string, string[]> = {};
                attributes.forEach(attr => {
                    const trimmedKey = attr.key.trim();
                    const valStr = attr.value.trim();
                    if (trimmedKey && valStr) {
                        const keyLower = trimmedKey.toLowerCase();
                        const matchedFacet = Object.entries(categoryFacets).find(([k]) => k.toLowerCase() === keyLower);
                        const canonicalKey = matchedFacet ? matchedFacet[0] : trimmedKey;
                        const options = matchedFacet ? matchedFacet[1] : [];

                        const vals = valStr.split(',').map(v => {
                            const trimmed = v.trim();
                            if (!trimmed) return '';
                            const match = options.find(opt => opt.toLowerCase() === trimmed.toLowerCase());
                            return match || trimmed;
                        }).filter(Boolean);

                        if (attrsObj[canonicalKey]) {
                            const merged = Array.from(new Set([...attrsObj[canonicalKey], ...vals]));
                            attrsObj[canonicalKey] = merged;
                        } else {
                            attrsObj[canonicalKey] = vals;
                        }
                    }
                });
                submitData.append('attributes', JSON.stringify(attrsObj));
            }

            // Images
            const existingUrls: string[] = [];
            images.forEach(img => {
                if (typeof img === 'string') {
                    existingUrls.push(img);
                } else {
                    existingUrls.push('NEW_IMAGE_MARKER');
                    submitData.append('images', img); // multer expects 'images' field for files
                }
            });

            if (isEdit && initialData?.id) {
                submitData.append('existingImages', JSON.stringify(existingUrls));
                await apiClient.put(`/catalog/products/${initialData.id}`, submitData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
                toast.success('Product updated successfully');
            } else {
                await apiClient.post('/catalog/products', submitData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
                toast.success('Product created successfully');
            }

            // Invalidate React Query cache so the dashboard immediately shows the new product
            queryClient.invalidateQueries({ queryKey: ['adminProducts'] });

            router.push('/staff/products');
            router.refresh();
        } catch (error: unknown) {
            const errData = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
            if (Array.isArray(errData)) {
                // Handle Zod array errors from backend
                const errors: Record<string, string> = {};
                errData.forEach((err: { path?: Array<string | number>; message?: string }) => {
                    const path = Array.isArray(err.path) ? err.path.join('.') : '';
                    if (path && err.message) {
                        errors[path] = err.message;
                    }
                });
                setFieldErrors(errors);
                toast.error('Please fix the errors in the form.');
            } else {
                toast.error(typeof errData === 'string' ? errData : 'Failed to save product');
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-8 max-w-4xl">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                
                {/* Left Column - Main Details */}
                <div className="md:col-span-2 space-y-6">
                    <Card>
                        <CardContent className="p-6 space-y-4">
                            <div className="space-y-2">
                                <Label htmlFor="name" className={fieldErrors.name ? 'text-destructive' : ''}>Product Name</Label>
                                <Input 
                                    id="name" 
                                    required 
                                    value={formData.name} 
                                    onChange={handleNameChange} 
                                    className={fieldErrors.name ? 'border-destructive' : ''}
                                />
                                {fieldErrors.name && <p className="text-sm text-destructive">{fieldErrors.name}</p>}
                            </div>
                            
                            <div className="space-y-2">
                                <Label htmlFor="description">Description</Label>
                                <div className="bg-background rounded-md h-[300px] pb-10">
                                    <ReactQuill 
                                        theme="snow" 
                                        value={formData.description} 
                                        onChange={(val) => setFormData({...formData, description: val})}
                                        className="h-full"
                                    />
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardContent className="p-6 space-y-4">
                            <Label>Images</Label>
                            <ImageUploader images={images} onChange={setImages} />
                        </CardContent>
                    </Card>
                </div>

                {/* Right Column - Organization & Pricing */}
                <div className="space-y-6">
                    <Card>
                        <CardContent className="p-6 space-y-4">
                            <div className="space-y-2">
                                <Label htmlFor="slug" className={fieldErrors.slug ? 'text-destructive' : ''}>URL Slug</Label>
                                <Input 
                                    id="slug" 
                                    required 
                                    value={formData.slug} 
                                    onChange={handleSlugChange} 
                                    className={fieldErrors.slug ? 'border-destructive' : ''}
                                />
                                {fieldErrors.slug && <p className="text-sm text-destructive">{fieldErrors.slug}</p>}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="category">Category</Label>
                                <Select value={formData.categoryId} onValueChange={handleCategoryChange}>
                                    <SelectTrigger id="category">
                                        <SelectValue placeholder="Select a category">
                                            {selectedCategory
                                                ? `${selectedCategoryParent ? `${selectedCategoryParent.name} › ` : ''}${selectedCategory.name}${selectedCategory.effectivelyActive === false || selectedCategory.isActive === false ? ' (Draft)' : ''}`
                                                : 'Select a category'}
                                        </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent alignItemWithTrigger={false} sideOffset={4}>
                                        {groupedHierarchy.map(({ root, subcategories }, groupIdx) => {
                                            const isDraftRoot = root.isActive === false;
                                            if (subcategories.length > 0) {
                                                const showLegacyParentItem = formData.categoryId === root.id;
                                                return (
                                                    <Fragment key={root.id}>
                                                        {groupIdx > 0 && <SelectSeparator />}
                                                        <SelectGroup>
                                                            <SelectLabel className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                                                <span>
                                                                    {root.name}
                                                                    {isDraftRoot ? ' (Draft)' : ''}
                                                                </span>
                                                                <span className="font-normal normal-case tracking-normal opacity-75">
                                                                    Choose subcategory
                                                                </span>
                                                            </SelectLabel>
                                                            {showLegacyParentItem && (
                                                                <SelectItem value={root.id} disabled className="pl-3 text-amber-600 dark:text-amber-400">
                                                                    {root.name} (Parent — move to subcategory)
                                                                </SelectItem>
                                                            )}
                                                            {subcategories.map((sub) => {
                                                                const isDraftSub = sub.effectivelyActive === false || sub.isActive === false;
                                                                return (
                                                                    <SelectItem key={sub.id} value={sub.id} className="pl-5">
                                                                        <span className="text-muted-foreground mr-1">└</span>
                                                                        {sub.name}
                                                                        {isDraftSub ? ' (Draft)' : ''}
                                                                    </SelectItem>
                                                                );
                                                            })}
                                                        </SelectGroup>
                                                    </Fragment>
                                                );
                                            }

                                            return (
                                                <Fragment key={root.id}>
                                                    {groupIdx > 0 && <SelectSeparator />}
                                                    <SelectItem value={root.id}>
                                                        {root.name}
                                                        {isDraftRoot ? ' (Draft)' : ''}
                                                    </SelectItem>
                                                </Fragment>
                                            );
                                        })}
                                    </SelectContent>
                                </Select>
                                {isLegacyParentWithChildrenSelected && (
                                    <p className="text-xs text-amber-600 dark:text-amber-400 flex items-start gap-1.5">
                                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                        <span>
                                            This product is currently assigned directly to the parent department. Reassign it to a specific subcategory so shoppers can filter it via subcategory pills.
                                        </span>
                                    </p>
                                )}
                                {selectedCategory && (selectedCategory.effectivelyActive === false || selectedCategory.isActive === false) && (
                                    <p className="text-xs text-muted-foreground">
                                        This category is currently in <strong>Draft</strong> mode and won&apos;t appear on the storefront until published.
                                    </p>
                                )}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="price" className={fieldErrors.price ? 'text-destructive' : ''}>Price (USD)</Label>
                                <Input 
                                    id="price" 
                                    type="number" 
                                    step="0.01" 
                                    min="0" 
                                    required 
                                    value={formData.price} 
                                    onChange={e => setFormData({...formData, price: e.target.value})} 
                                    className={fieldErrors.price ? 'border-destructive' : ''}
                                />
                                {fieldErrors.price && <p className="text-sm text-destructive">{fieldErrors.price}</p>}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="stock" className={fieldErrors.stockQuantity ? 'text-destructive' : ''}>Stock Quantity</Label>
                                <Input 
                                    id="stock" 
                                    type="number" 
                                    step="1" 
                                    min="0" 
                                    required 
                                    value={formData.stockQuantity} 
                                    onChange={e => setFormData({...formData, stockQuantity: e.target.value})} 
                                    className={fieldErrors.stockQuantity ? 'border-destructive' : ''}
                                />
                                {fieldErrors.stockQuantity && <p className="text-sm text-destructive">{fieldErrors.stockQuantity}</p>}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="maxPerOrder" className={fieldErrors.maxPerOrder ? 'text-destructive' : ''}>Max Quantity Per Order (Optional)</Label>
                                <Input 
                                    id="maxPerOrder" 
                                    type="number" 
                                    step="1" 
                                    min="1" 
                                    placeholder="No limit"
                                    value={formData.maxPerOrder} 
                                    onChange={e => setFormData({...formData, maxPerOrder: e.target.value})} 
                                    className={fieldErrors.maxPerOrder ? 'border-destructive' : ''}
                                />
                                {fieldErrors.maxPerOrder && <p className="text-sm text-destructive">{fieldErrors.maxPerOrder}</p>}
                            </div>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardContent className="p-6 space-y-4">
                            <div className="flex items-center justify-between">
                                <Label>Attributes</Label>
                                <Button type="button" variant="outline" size="sm" onClick={addAttribute}>
                                    <Plus className="w-3 h-3 mr-1" /> Add
                                </Button>
                            </div>
                            <div className="space-y-2">
                                {attributes.map((attr, idx) => {
                                    const keyLower = attr.key.trim().toLowerCase();
                                    const matchedFacet = Object.entries(categoryFacets).find(([k]) => k.toLowerCase() === keyLower);
                                    const options = matchedFacet ? matchedFacet[1] : [];
                                    const datalistId = `datalist-attr-${idx}-${attr.key.replace(/[^a-zA-Z0-9_-]/g, '')}`;

                                    return (
                                        <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                                            <Input 
                                                placeholder="Key (e.g. Color)" 
                                                value={attr.key} 
                                                onChange={e => updateAttribute(idx, 'key', e.target.value)} 
                                                className="w-full min-w-0"
                                            />
                                            <div className="relative w-full min-w-0">
                                                <Input 
                                                    list={options.length > 0 ? datalistId : undefined}
                                                    placeholder="Value (e.g. Blue)" 
                                                    value={attr.value} 
                                                    onChange={e => updateAttribute(idx, 'value', e.target.value)}
                                                    className="w-full min-w-0"
                                                />
                                                {options.length > 0 && (
                                                    <datalist id={datalistId}>
                                                        {options.map((opt) => (
                                                            <option key={opt} value={opt} />
                                                        ))}
                                                    </datalist>
                                                )}
                                            </div>
                                            <Button 
                                                type="button" 
                                                variant="ghost" 
                                                size="icon" 
                                                className="h-8 w-8 shrink-0 text-destructive hover:text-destructive"
                                                onClick={() => removeAttribute(idx)}
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </Button>
                                        </div>
                                    );
                                })}
                                {attributes.length === 0 && (
                                    <p className="text-xs text-muted-foreground">No custom attributes added.</p>
                                )}
                            </div>
                        </CardContent>
                    </Card>

                    <Button type="submit" className="w-full" disabled={saving}>
                        {saving ? 'Saving...' : 'Save Product'}
                    </Button>
                </div>
            </div>
        </form>
    );
}
