'use client';

import { useEffect, useState, useRef, useMemo } from 'react';
import { apiClient } from '@/lib/api';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Trash2, Edit, Plus, ImageIcon, X, Loader2, UploadCloud, Search, FolderSearch, CornerDownRight } from 'lucide-react';
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';

interface Category {
    id: string;
    name: string;
    slug: string;
    parentId: string | null;
    attributeTemplate: string[];
    imageUrl: string | null;
}

export default function CategoriesDashboard() {
    const { staff } = useStaffAuthStore();
    const canWrite = staff?.role === 'admin' || hasPermission(staff, 'catalog:write');
    const canDelete = staff?.role === 'admin' || hasPermission(staff, 'catalog:delete');

    const [categories, setCategories] = useState<Category[]>([]);
    const [loading, setLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');

    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [editingCategory, setEditingCategory] = useState<Category | null>(null);
    const [formData, setFormData] = useState<{name: string, slug: string, attributeTemplate: string[], parentId: string | null}>({ name: '', slug: '', attributeTemplate: [], parentId: null });
    const [attributeInput, setAttributeInput] = useState('');
    
    const [imageFile, setImageFile] = useState<File | null>(null);
    const [existingImageUrl, setExistingImageUrl] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        fetchCategories();
    }, []);

    const fetchCategories = async () => {
        try {
            const res = await apiClient.get('/catalog/categories');
            setCategories(res.data);
        } catch (error) {
            toast.error("Failed to fetch categories");
        } finally {
            setLoading(false);
        }
    };

    const handleDelete = async (id: string) => {
        try {
            await apiClient.delete(`/catalog/categories/${id}`);
            setCategories(categories.filter(c => c.id !== id));
            toast.success("Category deleted successfully");
        } catch (error: any) {
            toast.error(error.response?.data?.error || "Failed to delete category");
        }
    };

    const handleSave = async () => {
        setIsSaving(true);
        try {
            const payload = {
                ...formData,
                parentId: formData.parentId === "none" || !formData.parentId ? null : formData.parentId
            };

            let savedCategoryId = '';

            if (editingCategory) {
                const res = await apiClient.put(`/catalog/categories/${editingCategory.id}`, payload);
                savedCategoryId = editingCategory.id;
                toast.success("Category updated");
            } else {
                const res = await apiClient.post('/catalog/categories', payload);
                savedCategoryId = res.data.id;
                toast.success("Category created");
            }

            if (imageFile) {
                const uploadData = new FormData();
                uploadData.append('image', imageFile);
                await apiClient.post(`/catalog/categories/${savedCategoryId}/image`, uploadData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
            }

            setIsDialogOpen(false);
            fetchCategories(); // Refetch to get new image URL and updated data
        } catch (error: any) {
            toast.error(error.response?.data?.error || "Failed to save category");
        } finally {
            setIsSaving(false);
        }
    };

    const openCreateDialog = () => {
        setEditingCategory(null);
        setFormData({ name: '', slug: '', attributeTemplate: [], parentId: null });
        setAttributeInput('');
        setImageFile(null);
        setExistingImageUrl(null);
        setIsDialogOpen(true);
    };

    const openEditDialog = (category: Category) => {
        setEditingCategory(category);
        setFormData({ 
            name: category.name, 
            slug: category.slug, 
            attributeTemplate: category.attributeTemplate || [],
            parentId: category.parentId || null
        });
        setAttributeInput('');
        setImageFile(null);
        setExistingImageUrl(category.imageUrl);
        setIsDialogOpen(true);
    };

    const handleAddAttribute = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            const val = attributeInput.trim();
            if (val && !formData.attributeTemplate.includes(val)) {
                setFormData({
                    ...formData,
                    attributeTemplate: [...formData.attributeTemplate, val]
                });
            }
            setAttributeInput('');
        }
    };

    const removeAttribute = (attrToRemove: string) => {
        setFormData({
            ...formData,
            attributeTemplate: formData.attributeTemplate.filter(attr => attr !== attrToRemove)
        });
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file && file.type.startsWith('image/')) {
            setImageFile(file);
            setExistingImageUrl(null);
        }
    };

    const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
    };

    const isFormValid = formData.name.trim().length > 0 && formData.slug.trim().length > 0;
    const editingCategoryHasChildren = editingCategory
        ? categories.some(c => c.parentId === editingCategory.id)
        : false;
    // Enforce 2-level hierarchy: only root categories (excluding self) can be chosen as parents
    const availableParentCategories = categories.filter(
        c => !c.parentId && (!editingCategory || c.id !== editingCategory.id)
    );
    
    const filteredCategories = categories.filter(c => 
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
        c.slug.toLowerCase().includes(searchQuery.toLowerCase())
    );

    const organizedCategories = useMemo(() => {
        if (searchQuery.trim() !== '') {
            return filteredCategories;
        }
        
        const rootCategories = categories.filter(c => !c.parentId);
        const childrenMap = new Map<string, Category[]>();
        
        categories.forEach(c => {
            if (c.parentId) {
                if (!childrenMap.has(c.parentId)) childrenMap.set(c.parentId, []);
                childrenMap.get(c.parentId)!.push(c);
            }
        });

        const flattened: Category[] = [];
        rootCategories.forEach(root => {
            flattened.push(root);
            const children = childrenMap.get(root.id) || [];
            children.forEach(child => flattened.push(child));
        });

        const inFlattened = new Set(flattened.map(c => c.id));
        categories.forEach(c => {
            if (!inFlattened.has(c.id)) {
                flattened.push(c);
            }
        });

        return flattened;
    }, [categories, filteredCategories, searchQuery]);

    const getParentName = (parentId: string | null) => {
        if (!parentId) return null;
        return categories.find(c => c.id === parentId)?.name;
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-4">
                <div className="relative w-full sm:w-72">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                        type="text"
                        placeholder="Search categories..."
                        className="pl-8"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>
                {canWrite && (
                    <Button onClick={openCreateDialog} className="w-full sm:w-auto">
                        <Plus className="w-4 h-4 mr-2" />
                        Add Category
                    </Button>
                )}
            </div>
            
            <div className="rounded-md border bg-card">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[80px]">Image</TableHead>
                            <TableHead>Name</TableHead>
                            <TableHead>Parent category</TableHead>
                            <TableHead>Slug</TableHead>
                            <TableHead>Attributes</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {loading ? (
                            Array.from({ length: 5 }).map((_, i) => (
                                <TableRow key={i}>
                                    <TableCell>
                                        <Skeleton className="w-10 h-10 rounded-md" />
                                    </TableCell>
                                    <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                                    <TableCell className="text-right">
                                        <div className="flex justify-end gap-2">
                                            <Skeleton className="h-8 w-8 rounded-md" />
                                            <Skeleton className="h-8 w-8 rounded-md" />
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))
                        ) : organizedCategories.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={6} className="h-48 text-center">
                                    <div className="flex flex-col items-center justify-center text-muted-foreground space-y-2">
                                        <FolderSearch className="w-12 h-12 opacity-50 mb-2" />
                                        <p className="text-lg font-medium text-foreground">No categories found</p>
                                        <p className="text-sm">Try adjusting your search or create a new category.</p>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : (
                            organizedCategories.map((category) => (
                                <TableRow key={category.id}>
                                    <TableCell>
                                        <div className="w-10 h-10 rounded-md overflow-hidden bg-muted flex items-center justify-center">
                                            {category.imageUrl ? (
                                                /* eslint-disable-next-line @next/next/no-img-element */
                                                <img src={category.imageUrl} alt={category.name} className="w-full h-full object-cover" />
                                            ) : (
                                                <ImageIcon className="w-4 h-4 text-muted-foreground opacity-50" />
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        {category.parentId && searchQuery.trim() === '' ? (
                                            <div className="font-medium pl-6 text-muted-foreground flex items-center gap-1.5">
                                                <CornerDownRight className="w-3.5 h-3.5 opacity-60" />
                                                {category.name}
                                            </div>
                                        ) : (
                                            <div className="font-medium text-foreground">{category.name}</div>
                                        )}
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {category.parentId ? getParentName(category.parentId) || "Unknown Parent" : "-"}
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">{category.slug}</TableCell>
                                    <TableCell>
                                        {category.attributeTemplate && category.attributeTemplate.length > 0 ? (
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                {category.attributeTemplate.slice(0, 2).map(attr => (
                                                    <Badge key={attr} variant="secondary" className="text-[10px] px-1.5 py-0">
                                                        {attr}
                                                    </Badge>
                                                ))}
                                                {category.attributeTemplate.length > 2 && (
                                                    <span className="text-[10px] text-muted-foreground font-medium">
                                                        +{category.attributeTemplate.length - 2} more
                                                    </span>
                                                )}
                                            </div>
                                        ) : (
                                            <span className="text-muted-foreground/50">-</span>
                                        )}
                                    </TableCell>
                                    <TableCell className="text-right space-x-2">
                                        {canWrite && (
                                            <Button variant="outline" size="sm" onClick={() => openEditDialog(category)}>
                                                <Edit className="w-4 h-4" />
                                            </Button>
                                        )}
                                        {canDelete && (
                                            <AlertDialog>
                                                <AlertDialogTrigger render={<Button variant="destructive" size="sm" />}>
                                                    <Trash2 className="w-4 h-4" />
                                                </AlertDialogTrigger>
                                                <AlertDialogContent>
                                                    <AlertDialogHeader>
                                                        <AlertDialogTitle>Delete Category</AlertDialogTitle>
                                                        <AlertDialogDescription>
                                                            Are you sure? If this category has linked products or subcategories, deletion will be blocked.
                                                        </AlertDialogDescription>
                                                    </AlertDialogHeader>
                                                    <AlertDialogFooter>
                                                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                        <AlertDialogAction onClick={() => handleDelete(category.id)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                                                            Delete
                                                        </AlertDialogAction>
                                                    </AlertDialogFooter>
                                                </AlertDialogContent>
                                            </AlertDialog>
                                        )}
                                        {!canWrite && !canDelete && (
                                            <span className="text-xs text-muted-foreground">Read Only</span>
                                        )}
                                    </TableCell>
                                </TableRow>
                            ))
                        )}
                    </TableBody>
                </Table>
            </div>

            <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{editingCategory ? 'Edit Category' : 'Create Category'}</DialogTitle>
                        <DialogDescription>
                            Enter the details for the category. The slug must be unique.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-6 py-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label htmlFor="name">Name <span className="text-destructive">*</span></Label>
                                <Input 
                                    id="name" 
                                    value={formData.name} 
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setFormData({
                                            ...formData,
                                            name: val,
                                            ...( !editingCategory ? { slug: val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '') } : {} )
                                        });
                                    }} 
                                    placeholder="E.g. Men's Clothing"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="slug">Slug <span className="text-destructive">*</span></Label>
                                <Input 
                                    id="slug" 
                                    value={formData.slug} 
                                    onChange={(e) => setFormData({ ...formData, slug: e.target.value })} 
                                    placeholder="mens-clothing"
                                />
                            </div>
                        </div>

                        <div className="space-y-2">
                            <Label>Parent Category</Label>
                            <Select 
                                value={formData.parentId || "none"} 
                                onValueChange={(val) => setFormData({ ...formData, parentId: val })}
                                disabled={editingCategoryHasChildren}
                            >
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder="Select parent category">
                                        {formData.parentId && formData.parentId !== 'none'
                                            ? categories.find(c => c.id === formData.parentId)?.name || formData.parentId
                                            : "None (Root Category)"}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent alignItemWithTrigger={false} sideOffset={4}>
                                    <SelectItem value="none">None (Root Category)</SelectItem>
                                    {availableParentCategories.map((cat) => (
                                        <SelectItem key={cat.id} value={cat.id}>{cat.name}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <p className="text-xs text-muted-foreground">
                                {editingCategoryHasChildren
                                    ? "This category has subcategories and must remain a root category."
                                    : "Assigning a root parent creates a 2-level subcategory structure."}
                            </p>
                        </div>

                        <div className="space-y-3">
                            <Label>Attribute Template</Label>
                            <div className="flex flex-wrap gap-2 mb-2">
                                {formData.attributeTemplate.map(attr => (
                                    <Badge key={attr} variant="secondary" className="px-3 py-1 text-sm font-normal">
                                        {attr}
                                        <button 
                                            type="button" 
                                            onClick={() => removeAttribute(attr)}
                                            className="ml-2 pointer-events-auto rounded-full hover:bg-muted focus:outline-none"
                                        >
                                            <X className="w-3 h-3 hover:text-destructive transition-colors" />
                                        </button>
                                    </Badge>
                                ))}
                            </div>
                            <Input 
                                value={attributeInput} 
                                onChange={(e) => setAttributeInput(e.target.value)} 
                                onKeyDown={handleAddAttribute}
                                placeholder="Type attribute and press Enter (e.g. Brand, Color, Size)"
                            />
                            <p className="text-xs text-muted-foreground">
                                These attributes will automatically pre-populate when creating a product in this category.
                            </p>
                        </div>

                        <div className="space-y-2">
                            <Label>Category Image</Label>
                            
                            <div 
                                className="border-2 border-dashed border-border rounded-xl p-8 hover:bg-muted/50 cursor-pointer transition-colors relative flex flex-col items-center justify-center text-center overflow-hidden min-h-[160px]"
                                onClick={() => fileInputRef.current?.click()}
                                onDrop={handleDrop}
                                onDragOver={handleDragOver}
                            >
                                {imageFile || existingImageUrl ? (
                                    <>
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img 
                                            src={imageFile ? URL.createObjectURL(imageFile) : existingImageUrl!} 
                                            alt="Preview" 
                                            className="absolute inset-0 w-full h-full object-cover" 
                                        />
                                        <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 transition-opacity flex items-center justify-center">
                                            <Button 
                                                type="button" 
                                                variant="destructive" 
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setImageFile(null);
                                                    setExistingImageUrl(null);
                                                }}
                                            >
                                                <Trash2 className="w-4 h-4 mr-2" />
                                                Remove Image
                                            </Button>
                                        </div>
                                    </>
                                ) : (
                                    <div className="flex flex-col items-center text-muted-foreground">
                                        <UploadCloud className="w-10 h-10 mb-3 opacity-50" />
                                        <p className="text-sm font-medium">Click or drag image to upload</p>
                                        <p className="text-xs mt-1 opacity-75">SVG, PNG, JPG or GIF (max. 5MB)</p>
                                    </div>
                                )}
                            </div>

                            <input 
                                type="file" 
                                accept="image/*"
                                className="hidden"
                                ref={fileInputRef}
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) {
                                        setImageFile(file);
                                        setExistingImageUrl(null);
                                    }
                                }} 
                            />
                        </div>
                    </div>
                    <DialogFooter className="pt-2">
                        <Button variant="outline" onClick={() => setIsDialogOpen(false)} disabled={isSaving}>Cancel</Button>
                        <Button onClick={handleSave} disabled={!isFormValid || isSaving}>
                            {isSaving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {isSaving ? "Saving..." : "Save Category"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
