'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { ImageUploader, MixedImage } from './ImageUploader';
import { Plus, Trash2 } from 'lucide-react';
import dynamic from 'next/dynamic';
import 'react-quill-new/dist/quill.snow.css';

const ReactQuill = dynamic(() => import('react-quill-new'), { ssr: false });

interface Category {
    id: string;
    name: string;
}

interface Attribute {
    key: string;
    value: string;
}

interface ProductFormProps {
    initialData?: any;
    isEdit?: boolean;
}

export function ProductForm({ initialData, isEdit }: ProductFormProps) {
    const router = useRouter();
    const [categories, setCategories] = useState<Category[]>([]);
    const [saving, setSaving] = useState(false);

    const [formData, setFormData] = useState({
        name: initialData?.name || '',
        slug: initialData?.slug || '',
        price: initialData?.price ? (initialData.price / 100).toString() : '',
        stockQuantity: initialData?.stockQuantity?.toString() || '0',
        categoryId: initialData?.categoryId || '',
        description: initialData?.description || ''
    });

    // Parse attributes
    const [attributes, setAttributes] = useState<Attribute[]>(() => {
        if (!initialData?.attributes) return [];
        return Object.entries(initialData.attributes).map(([key, value]) => ({ key, value: String(value) }));
    });

    const [images, setImages] = useState<MixedImage[]>(initialData?.images || []);

    useEffect(() => {
        apiClient.get('/catalog/categories').then(res => setCategories(res.data));
    }, []);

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

        try {
            const submitData = new FormData();
            submitData.append('name', formData.name);
            submitData.append('slug', formData.slug);
            submitData.append('price', (parseFloat(formData.price) * 100).toString());
            submitData.append('stockQuantity', formData.stockQuantity);
            
            if (formData.categoryId) {
                submitData.append('categoryId', formData.categoryId);
            }
            if (formData.description) {
                submitData.append('description', formData.description);
            }

            // Attributes
            if (attributes.length > 0) {
                const attrsObj: Record<string, string> = {};
                attributes.forEach(attr => {
                    if (attr.key.trim()) attrsObj[attr.key.trim()] = attr.value.trim();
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

            if (isEdit) {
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

            router.push('/dashboard/products');
            router.refresh();
        } catch (error: any) {
            toast.error(error.response?.data?.error || 'Failed to save product');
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
                                <Label htmlFor="name">Product Name</Label>
                                <Input id="name" required value={formData.name} onChange={handleNameChange} />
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
                                <Label htmlFor="slug">URL Slug</Label>
                                <Input id="slug" required value={formData.slug} onChange={handleSlugChange} />
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="category">Category</Label>
                                <Select value={formData.categoryId} onValueChange={val => setFormData({...formData, categoryId: val})}>
                                    <SelectTrigger>
                                        <SelectValue placeholder="Select a category">
                                            {formData.categoryId 
                                                ? categories.find(c => c.id === formData.categoryId)?.name || "Select a category" 
                                                : "Select a category"
                                            }
                                        </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent>
                                        {categories.map(cat => (
                                            <SelectItem key={cat.id} value={cat.id}>{cat.name}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="price">Price (USD)</Label>
                                <Input id="price" type="number" step="0.01" min="0" required value={formData.price} onChange={e => setFormData({...formData, price: e.target.value})} />
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="stock">Stock Quantity</Label>
                                <Input id="stock" type="number" step="1" min="0" required value={formData.stockQuantity} onChange={e => setFormData({...formData, stockQuantity: e.target.value})} />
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
                                {attributes.map((attr, idx) => (
                                    <div key={idx} className="flex gap-2">
                                        <Input placeholder="Key (e.g. Color)" value={attr.key} onChange={e => updateAttribute(idx, 'key', e.target.value)} />
                                        <Input placeholder="Value (e.g. Blue)" value={attr.value} onChange={e => updateAttribute(idx, 'value', e.target.value)} />
                                        <Button type="button" variant="ghost" size="icon" onClick={() => removeAttribute(idx)}>
                                            <Trash2 className="w-4 h-4 text-destructive" />
                                        </Button>
                                    </div>
                                ))}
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
