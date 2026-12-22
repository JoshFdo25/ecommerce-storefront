'use client';

import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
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
import {
    Trash2,
    Edit,
    Plus,
    ImageIcon,
    X,
    Loader2,
    UploadCloud,
    Search,
    FolderSearch,
    CornerDownRight,
    ChevronDown,
    ChevronRight,
    Layers,
    Tag,
    Eye,
    EyeOff,
    AlertTriangle,
    ChevronsDownUp,
    ChevronsUpDown,
    Crop,
} from 'lucide-react';
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';
import { CategoryImageCropDialog } from '@/components/CategoryImageCropDialog';

interface AdminCategory {
    id: string;
    name: string;
    slug: string;
    parentId: string | null;
    attributeTemplate: string[];
    imageUrl: string | null;
    displayOrder: number;
    isActive: boolean;
    effectivelyActive: boolean;
    directProductCount: number;
    productCount: number;
    subcategoryCount: number;
}

type FilterMode = 'all' | 'departments' | 'subcategories' | 'drafts';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB

function sortCategories(a: AdminCategory, b: AdminCategory): number {
    const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.name.localeCompare(b.name);
}

function slugifyName(value: string): string {
    return value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '');
}

function extractApiError(error: unknown, fallback: string): string {
    const raw = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
    if (typeof raw === 'string' && raw.trim()) return raw;
    if (Array.isArray(raw) && raw.length > 0) {
        const first = raw[0] as { message?: unknown };
        if (typeof first?.message === 'string') return first.message;
    }
    return fallback;
}

export default function CategoriesDashboard() {
    const { staff } = useStaffAuthStore();
    const canWrite = staff?.role === 'admin' || hasPermission(staff, 'catalog:write');
    const canDelete = staff?.role === 'admin' || hasPermission(staff, 'catalog:delete');

    const [categories, setCategories] = useState<AdminCategory[]>([]);
    const [loading, setLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [togglingId, setTogglingId] = useState<string | null>(null);
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [filterMode, setFilterMode] = useState<FilterMode>('all');
    const [collapsedParents, setCollapsedParents] = useState<Record<string, boolean>>({});

    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [editingCategory, setEditingCategory] = useState<AdminCategory | null>(null);
    const [formData, setFormData] = useState<{
        name: string;
        slug: string;
        attributeTemplate: string[];
        parentId: string | null;
        displayOrder: string;
        isActive: boolean;
    }>({
        name: '',
        slug: '',
        attributeTemplate: [],
        parentId: null,
        displayOrder: '0',
        isActive: true,
    });
    const [attributeInput, setAttributeInput] = useState('');

    const [sourceImageFile, setSourceImageFile] = useState<File | null>(null);
    const [imageFile, setImageFile] = useState<File | null>(null);
    const [existingImageUrl, setExistingImageUrl] = useState<string | null>(null);
    const [removeExistingImage, setRemoveExistingImage] = useState(false);
    const [isCropDialogOpen, setIsCropDialogOpen] = useState(false);
    const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
    const [reCropRemoteUrl, setReCropRemoteUrl] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const fetchCategories = useCallback(async () => {
        try {
            const res = await apiClient.get('/catalog/admin/categories');
            setCategories(Array.isArray(res.data) ? res.data : []);
        } catch (error: unknown) {
            toast.error(extractApiError(error, 'Failed to fetch categories'));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiClient.get('/catalog/admin/categories');
                if (!cancelled) {
                    setCategories(Array.isArray(res.data) ? res.data : []);
                }
            } catch (error: unknown) {
                if (!cancelled) {
                    toast.error(extractApiError(error, 'Failed to fetch categories'));
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    // Derive preview & cropper object URLs via useMemo and revoke cleanly in effect cleanup
    const imagePreviewUrl = useMemo(
        () => (imageFile ? URL.createObjectURL(imageFile) : null),
        [imageFile]
    );

    const pendingCropObjectUrl = useMemo(
        () => (pendingCropFile ? URL.createObjectURL(pendingCropFile) : null),
        [pendingCropFile]
    );

    useEffect(() => {
        if (!imagePreviewUrl) return;
        return () => URL.revokeObjectURL(imagePreviewUrl);
    }, [imagePreviewUrl]);

    useEffect(() => {
        if (!pendingCropObjectUrl) return;
        return () => URL.revokeObjectURL(pendingCropObjectUrl);
    }, [pendingCropObjectUrl]);

    const categoryById = useMemo(
        () => new Map(categories.map((c) => [c.id, c])),
        [categories]
    );

    const parentIdsWithChildren = useMemo(
        () => categories.filter((c) => !c.parentId && c.subcategoryCount > 0).map((c) => c.id),
        [categories]
    );

    const allParentsCollapsed = useMemo(
        () => parentIdsWithChildren.length > 0 && parentIdsWithChildren.every((id) => collapsedParents[id]),
        [parentIdsWithChildren, collapsedParents]
    );

    const toggleCollapseParent = (id: string) => {
        setCollapsedParents((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const toggleExpandCollapseAll = () => {
        if (allParentsCollapsed) {
            setCollapsedParents({});
        } else {
            const next: Record<string, boolean> = {};
            for (const id of parentIdsWithChildren) {
                next[id] = true;
            }
            setCollapsedParents(next);
        }
    };

    const handleDelete = async (id: string) => {
        setDeletingId(id);
        try {
            await apiClient.delete(`/catalog/categories/${id}`);
            toast.success('Category deleted successfully');
            await fetchCategories();
        } catch (error: unknown) {
            toast.error(extractApiError(error, 'Failed to delete category'));
        } finally {
            setDeletingId(null);
        }
    };

    const handleQuickToggleActive = async (category: AdminCategory) => {
        if (!canWrite || togglingId) return;
        const nextActive = !category.isActive;
        setTogglingId(category.id);
        try {
            await apiClient.put(`/catalog/categories/${category.id}`, { isActive: nextActive });
            toast.success(
                nextActive
                    ? `"${category.name}" published to storefront`
                    : `"${category.name}" moved to draft`
            );
            await fetchCategories();
        } catch (error: unknown) {
            toast.error(extractApiError(error, 'Failed to update category visibility'));
        } finally {
            setTogglingId(null);
        }
    };

    const handleSelectFile = (file: File | null | undefined) => {
        if (!file) return;
        if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
            toast.error('Unsupported file format. Please upload a PNG, JPG, WebP, or GIF image.');
            return;
        }
        if (file.size > MAX_IMAGE_SIZE_BYTES) {
            toast.error('Image is too large. Maximum file size is 5MB.');
            return;
        }
        setReCropRemoteUrl(null);
        setPendingCropFile(file);
        setIsCropDialogOpen(true);
    };

    const handleCropConfirm = (croppedFile: File) => {
        if (pendingCropFile) {
            setSourceImageFile(pendingCropFile);
            setExistingImageUrl(null);
        }
        setImageFile(croppedFile);
        setRemoveExistingImage(false);
        setPendingCropFile(null);
        setReCropRemoteUrl(null);
    };

    const handleOpenReCrop = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (sourceImageFile) {
            setReCropRemoteUrl(null);
            setPendingCropFile(sourceImageFile);
            setIsCropDialogOpen(true);
            return;
        }
        if (existingImageUrl) {
            setPendingCropFile(null);
            setReCropRemoteUrl(existingImageUrl);
            setIsCropDialogOpen(true);
        }
    };

    const handleRemoveImage = (e: React.MouseEvent) => {
        e.stopPropagation();
        setSourceImageFile(null);
        setImageFile(null);
        setExistingImageUrl(null);
        setPendingCropFile(null);
        setReCropRemoteUrl(null);
        if (editingCategory?.imageUrl) {
            setRemoveExistingImage(true);
        }
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    const parsedDisplayOrder = Number.parseInt(formData.displayOrder, 10);
    const isDisplayOrderValid =
        formData.displayOrder.trim() === '' ||
        (Number.isInteger(parsedDisplayOrder) && parsedDisplayOrder >= 0 && parsedDisplayOrder <= 9999);
    const normalizedSlug = formData.slug.trim().toLowerCase();
    const isSlugFormatValid = normalizedSlug.length > 0 && SLUG_REGEX.test(normalizedSlug);
    const isFormValid = formData.name.trim().length > 0 && isSlugFormatValid && isDisplayOrderValid;

    const handleSave = async () => {
        if (!isFormValid) return;
        setIsSaving(true);
        try {
            const pendingAttr = attributeInput.trim();
            const finalAttributes = pendingAttr &&
                !formData.attributeTemplate.some((a) => a.toLowerCase() === pendingAttr.toLowerCase())
                ? [...formData.attributeTemplate, pendingAttr]
                : formData.attributeTemplate;

            const safeDisplayOrder =
                formData.displayOrder.trim() === '' ? 0 : Math.max(0, Math.min(9999, parsedDisplayOrder));

            const payload: Record<string, unknown> = {
                name: formData.name.trim(),
                slug: normalizedSlug,
                attributeTemplate: finalAttributes,
                parentId: formData.parentId === 'none' || !formData.parentId ? null : formData.parentId,
                displayOrder: safeDisplayOrder,
                isActive: formData.isActive,
            };

            if (editingCategory && removeExistingImage && !imageFile) {
                payload.removeImage = true;
            }

            let savedCategoryId = '';
            if (editingCategory) {
                await apiClient.put(`/catalog/categories/${editingCategory.id}`, payload);
                savedCategoryId = editingCategory.id;
            } else {
                const res = await apiClient.post('/catalog/categories', payload);
                savedCategoryId = res.data.id;
            }

            if (imageFile) {
                const uploadData = new FormData();
                uploadData.append('image', imageFile);
                await apiClient.post(`/catalog/categories/${savedCategoryId}/image`, uploadData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
            }

            toast.success(editingCategory ? 'Category updated' : 'Category created');
            setIsDialogOpen(false);
            await fetchCategories();
        } catch (error: unknown) {
            toast.error(extractApiError(error, 'Failed to save category'));
        } finally {
            setIsSaving(false);
        }
    };

    const openCreateDialog = (prefillParent?: AdminCategory) => {
        setEditingCategory(null);
        const defaultOrder = prefillParent
            ? prefillParent.subcategoryCount
            : categories.filter((c) => !c.parentId).length;

        setFormData({
            name: '',
            slug: '',
            attributeTemplate: [],
            parentId: prefillParent ? prefillParent.id : null,
            displayOrder: String(defaultOrder),
            isActive: prefillParent ? prefillParent.isActive : true,
        });
        setAttributeInput('');
        setSourceImageFile(null);
        setImageFile(null);
        setExistingImageUrl(null);
        setRemoveExistingImage(false);
        setPendingCropFile(null);
        setReCropRemoteUrl(null);
        setIsCropDialogOpen(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setIsDialogOpen(true);
    };

    const openEditDialog = (category: AdminCategory) => {
        setEditingCategory(category);
        setFormData({
            name: category.name,
            slug: category.slug,
            attributeTemplate: category.attributeTemplate || [],
            parentId: category.parentId || null,
            displayOrder: String(category.displayOrder ?? 0),
            isActive: category.isActive,
        });
        setAttributeInput('');
        setSourceImageFile(null);
        setImageFile(null);
        setExistingImageUrl(category.imageUrl);
        setRemoveExistingImage(false);
        setPendingCropFile(null);
        setReCropRemoteUrl(null);
        setIsCropDialogOpen(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setIsDialogOpen(true);
    };

    const commitAttributeInput = () => {
        const val = attributeInput.trim();
        if (val && !formData.attributeTemplate.some((a) => a.toLowerCase() === val.toLowerCase())) {
            setFormData((prev) => ({
                ...prev,
                attributeTemplate: [...prev.attributeTemplate, val],
            }));
        }
        setAttributeInput('');
    };

    const handleAddAttribute = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            commitAttributeInput();
        }
    };

    const removeAttribute = (attrToRemove: string) => {
        setFormData((prev) => ({
            ...prev,
            attributeTemplate: prev.attributeTemplate.filter((attr) => attr !== attrToRemove),
        }));
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        handleSelectFile(e.dataTransfer.files?.[0]);
    };

    const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
    };

    const editingCategoryHasChildren = editingCategory
        ? editingCategory.subcategoryCount > 0
        : false;

    // Enforce 2-level hierarchy: only root departments (excluding self) can be chosen as parents
    const availableParentCategories = useMemo(
        () =>
            categories
                .filter((c) => !c.parentId && (!editingCategory || c.id !== editingCategory.id))
                .sort(sortCategories),
        [categories, editingCategory]
    );

    const counts = useMemo(() => {
        const departments = categories.filter((c) => !c.parentId).length;
        const subcategories = categories.filter((c) => Boolean(c.parentId)).length;
        const drafts = categories.filter((c) => !c.isActive || !c.effectivelyActive).length;
        return { all: categories.length, departments, subcategories, drafts };
    }, [categories]);

    const isTreeView = filterMode === 'all' && searchQuery.trim() === '';

    const organizedCategories = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();

        if (!isTreeView) {
            return categories
                .filter((c) => {
                    if (filterMode === 'departments' && c.parentId) return false;
                    if (filterMode === 'subcategories' && !c.parentId) return false;
                    if (filterMode === 'drafts' && c.isActive && c.effectivelyActive) return false;
                    if (query) {
                        const parentName = c.parentId ? (categoryById.get(c.parentId)?.name || '').toLowerCase() : '';
                        return (
                            c.name.toLowerCase().includes(query) ||
                            c.slug.toLowerCase().includes(query) ||
                            parentName.includes(query)
                        );
                    }
                    return true;
                })
                .sort((a, b) => {
                    // Group roots first, then sort by displayOrder & name
                    if (!a.parentId && b.parentId) return -1;
                    if (a.parentId && !b.parentId) return 1;
                    return sortCategories(a, b);
                });
        }

        const rootCategories = categories.filter((c) => !c.parentId).sort(sortCategories);
        const childrenMap = new Map<string, AdminCategory[]>();

        for (const c of categories) {
            if (c.parentId) {
                const list = childrenMap.get(c.parentId) || [];
                list.push(c);
                childrenMap.set(c.parentId, list);
            }
        }
        for (const [parentId, list] of childrenMap.entries()) {
            childrenMap.set(parentId, list.sort(sortCategories));
        }

        const flattened: AdminCategory[] = [];
        for (const root of rootCategories) {
            flattened.push(root);
            if (!collapsedParents[root.id]) {
                const children = childrenMap.get(root.id) || [];
                for (const child of children) {
                    flattened.push(child);
                }
            }
        }

        return flattened;
    }, [categories, categoryById, collapsedParents, filterMode, isTreeView, searchQuery]);

    const activePreviewSrc = imagePreviewUrl || existingImageUrl;

    return (
        <div className="space-y-5">
            {/* Toolbar: Search, Segment Tabs, Expand/Collapse, Add Category */}
            <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1">
                    <div className="relative w-full sm:w-72">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input
                            type="text"
                            placeholder="Search categories or slugs..."
                            className="pl-8"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>

                    <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-1 gap-1 overflow-x-auto">
                        {(
                            [
                                { id: 'all', label: 'All', count: counts.all },
                                { id: 'departments', label: 'Departments', count: counts.departments },
                                { id: 'subcategories', label: 'Subcategories', count: counts.subcategories },
                                { id: 'drafts', label: 'Drafts', count: counts.drafts },
                            ] as const
                        ).map((tab) => {
                            const active = filterMode === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setFilterMode(tab.id)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                                        active
                                            ? 'bg-background text-foreground shadow-xs'
                                            : 'text-muted-foreground hover:text-foreground'
                                    }`}
                                >
                                    <span>{tab.label}</span>
                                    <span
                                        className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                                            active
                                                ? 'bg-muted text-foreground'
                                                : 'bg-muted/70 text-muted-foreground'
                                        }`}
                                    >
                                        {tab.count}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    {isTreeView && parentIdsWithChildren.length > 0 && (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={toggleExpandCollapseAll}
                            className="whitespace-nowrap"
                        >
                            {allParentsCollapsed ? (
                                <>
                                    <ChevronsUpDown className="w-3.5 h-3.5 mr-1.5" />
                                    Expand All
                                </>
                            ) : (
                                <>
                                    <ChevronsDownUp className="w-3.5 h-3.5 mr-1.5" />
                                    Collapse All
                                </>
                            )}
                        </Button>
                    )}

                    {canWrite && (
                        <Button onClick={() => openCreateDialog()} className="w-full sm:w-auto">
                            <Plus className="w-4 h-4 mr-2" />
                            Add Category
                        </Button>
                    )}
                </div>
            </div>

            {/* Categories Table */}
            <div className="rounded-md border bg-card overflow-x-auto">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[68px]">Image</TableHead>
                            <TableHead>Category</TableHead>
                            <TableHead className="w-[140px]">Status</TableHead>
                            <TableHead className="w-[72px] text-center">Order</TableHead>
                            <TableHead className="w-[120px]">Products</TableHead>
                            <TableHead>Attributes</TableHead>
                            <TableHead className="text-right w-[180px]">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {loading ? (
                            Array.from({ length: 5 }).map((_, i) => (
                                <TableRow key={i}>
                                    <TableCell><Skeleton className="w-10 h-10 rounded-md" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-44" /></TableCell>
                                    <TableCell><Skeleton className="h-5 w-20 rounded-full" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-8 mx-auto" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-28" /></TableCell>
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
                                <TableCell colSpan={7} className="h-48 text-center">
                                    <div className="flex flex-col items-center justify-center text-muted-foreground space-y-2">
                                        <FolderSearch className="w-12 h-12 opacity-50 mb-2" />
                                        <p className="text-lg font-medium text-foreground">No categories found</p>
                                        <p className="text-sm">Try adjusting your filters or create a new category.</p>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : (
                            organizedCategories.map((category) => {
                                const isRoot = !category.parentId;
                                const hasChildren = isRoot && category.subcategoryCount > 0;
                                const isCollapsed = Boolean(collapsedParents[category.id]);
                                const parentCat = category.parentId ? categoryById.get(category.parentId) : null;
                                const isToggling = togglingId === category.id;
                                const isDeleting = deletingId === category.id;
                                const deleteBlocked = category.subcategoryCount > 0 || category.directProductCount > 0;

                                return (
                                    <TableRow
                                        key={category.id}
                                        className={!category.effectivelyActive ? 'bg-muted/25' : undefined}
                                    >
                                        {/* Image */}
                                        <TableCell>
                                            <div className="w-10 h-10 rounded-md overflow-hidden bg-muted border border-border/50 flex items-center justify-center">
                                                {category.imageUrl ? (
                                                    /* eslint-disable-next-line @next/next/no-img-element */
                                                    <img
                                                        src={category.imageUrl}
                                                        alt={category.name}
                                                        className="w-full h-full object-cover"
                                                    />
                                                ) : (
                                                    <ImageIcon className="w-4 h-4 text-muted-foreground opacity-50" />
                                                )}
                                            </div>
                                        </TableCell>

                                        {/* Category Name, Tree Indent, Type & Slug */}
                                        <TableCell>
                                            <div className={`flex items-start gap-2 ${!isRoot && isTreeView ? 'pl-6' : ''}`}>
                                                {isTreeView && hasChildren ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => toggleCollapseParent(category.id)}
                                                        aria-label={isCollapsed ? `Expand ${category.name}` : `Collapse ${category.name}`}
                                                        className="mt-0.5 p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                                    >
                                                        {isCollapsed ? (
                                                            <ChevronRight className="w-4 h-4" />
                                                        ) : (
                                                            <ChevronDown className="w-4 h-4" />
                                                        )}
                                                    </button>
                                                ) : isTreeView && !isRoot ? (
                                                    <CornerDownRight className="w-3.5 h-3.5 mt-1 text-muted-foreground/60 shrink-0" />
                                                ) : null}

                                                <div className="min-w-0 space-y-1">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className={`font-medium ${isRoot ? 'text-foreground' : 'text-foreground/90'}`}>
                                                            {category.name}
                                                        </span>
                                                        {isRoot ? (
                                                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-medium gap-1">
                                                                <Layers className="w-2.5 h-2.5" />
                                                                Department
                                                                {category.subcategoryCount > 0 && ` (${category.subcategoryCount})`}
                                                            </Badge>
                                                        ) : (
                                                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 font-normal gap-1">
                                                                <Tag className="w-2.5 h-2.5" />
                                                                {!isTreeView && parentCat ? `${parentCat.name} › Sub` : 'Subcategory'}
                                                            </Badge>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-muted-foreground font-mono">
                                                        /{category.slug}
                                                    </div>
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Visibility Status */}
                                        <TableCell>
                                            <div className="flex flex-col items-start gap-1">
                                                {canWrite ? (
                                                    <button
                                                        type="button"
                                                        disabled={isToggling}
                                                        onClick={() => handleQuickToggleActive(category)}
                                                        title={
                                                            category.isActive
                                                                ? 'Click to move to Draft (hide from storefront)'
                                                                : 'Click to publish to storefront'
                                                        }
                                                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border transition-colors cursor-pointer disabled:opacity-60 ${
                                                            category.isActive
                                                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 hover:bg-emerald-500/20'
                                                                : 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25 hover:bg-amber-500/20'
                                                        }`}
                                                    >
                                                        {isToggling ? (
                                                            <Loader2 className="w-3 h-3 animate-spin" />
                                                        ) : category.isActive ? (
                                                            <Eye className="w-3 h-3" />
                                                        ) : (
                                                            <EyeOff className="w-3 h-3" />
                                                        )}
                                                        <span>{category.isActive ? 'Active' : 'Draft'}</span>
                                                    </button>
                                                ) : (
                                                    <Badge
                                                        variant="outline"
                                                        className={
                                                            category.isActive
                                                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
                                                                : 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25'
                                                        }
                                                    >
                                                        {category.isActive ? 'Active' : 'Draft'}
                                                    </Badge>
                                                )}

                                                {category.isActive && !category.effectivelyActive && (
                                                    <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                                        Hidden (Parent Draft)
                                                    </span>
                                                )}
                                            </div>
                                        </TableCell>

                                        {/* Display Order */}
                                        <TableCell className="text-center">
                                            <span className="inline-flex items-center justify-center px-2 py-0.5 rounded bg-muted text-xs font-mono text-muted-foreground">
                                                {category.displayOrder}
                                            </span>
                                        </TableCell>

                                        {/* Product Counts */}
                                        <TableCell>
                                            <div className="flex flex-col gap-0.5">
                                                <span className="text-sm font-medium text-foreground">
                                                    {isRoot ? category.productCount : category.directProductCount}{' '}
                                                    <span className="text-xs font-normal text-muted-foreground">
                                                        {(isRoot ? category.productCount : category.directProductCount) === 1
                                                            ? 'product'
                                                            : 'products'}
                                                    </span>
                                                </span>
                                                {hasChildren && category.directProductCount > 0 && (
                                                    <span
                                                        className="inline-flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium"
                                                        title="Products assigned directly to a parent department cannot be filtered via subcategory pills."
                                                    >
                                                        <AlertTriangle className="w-3 h-3 shrink-0" />
                                                        {category.directProductCount} on parent
                                                    </span>
                                                )}
                                            </div>
                                        </TableCell>

                                        {/* Attribute Template */}
                                        <TableCell>
                                            {category.attributeTemplate && category.attributeTemplate.length > 0 ? (
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    {category.attributeTemplate.slice(0, 2).map((attr) => (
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

                                        {/* Actions */}
                                        <TableCell className="text-right">
                                            <div className="flex items-center justify-end gap-1.5">
                                                {canWrite && isRoot && (
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => openCreateDialog(category)}
                                                        title={`Add subcategory under ${category.name}`}
                                                        className="h-8 px-2 text-xs"
                                                    >
                                                        <Plus className="w-3.5 h-3.5 mr-1" />
                                                        Sub
                                                    </Button>
                                                )}
                                                {canWrite && (
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => openEditDialog(category)}
                                                        className="h-8 w-8 p-0"
                                                        title={`Edit ${category.name}`}
                                                    >
                                                        <Edit className="w-3.5 h-3.5" />
                                                    </Button>
                                                )}
                                                {canDelete && (
                                                    <AlertDialog>
                                                        <AlertDialogTrigger
                                                            render={
                                                                <Button
                                                                    type="button"
                                                                    variant="destructive"
                                                                    size="sm"
                                                                    className="h-8 w-8 p-0"
                                                                    disabled={isDeleting}
                                                                    title={`Delete ${category.name}`}
                                                                />
                                                            }
                                                        >
                                                            {isDeleting ? (
                                                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                            ) : (
                                                                <Trash2 className="w-3.5 h-3.5" />
                                                            )}
                                                        </AlertDialogTrigger>
                                                        <AlertDialogContent>
                                                            <AlertDialogHeader>
                                                                <AlertDialogTitle>
                                                                    {deleteBlocked ? 'Cannot Delete Category' : `Delete "${category.name}"?`}
                                                                </AlertDialogTitle>
                                                                <AlertDialogDescription>
                                                                    {deleteBlocked ? (
                                                                        <>
                                                                            This category cannot be deleted yet because it still has{' '}
                                                                            {category.subcategoryCount > 0 && (
                                                                                <strong>
                                                                                    {category.subcategoryCount}{' '}
                                                                                    {category.subcategoryCount === 1 ? 'subcategory' : 'subcategories'}
                                                                                </strong>
                                                                            )}
                                                                            {category.subcategoryCount > 0 && category.directProductCount > 0 && ' and '}
                                                                            {category.directProductCount > 0 && (
                                                                                <strong>
                                                                                    {category.directProductCount}{' '}
                                                                                    {category.directProductCount === 1 ? 'linked product' : 'linked products'}
                                                                                </strong>
                                                                            )}
                                                                            . Please delete or reassign them first.
                                                                        </>
                                                                    ) : (
                                                                        'This will permanently delete the category and remove its image from storage. This action cannot be undone.'
                                                                    )}
                                                                </AlertDialogDescription>
                                                            </AlertDialogHeader>
                                                            <AlertDialogFooter>
                                                                <AlertDialogCancel>
                                                                    {deleteBlocked ? 'Close' : 'Cancel'}
                                                                </AlertDialogCancel>
                                                                {!deleteBlocked && (
                                                                    <AlertDialogAction
                                                                        onClick={() => handleDelete(category.id)}
                                                                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                                                    >
                                                                        Delete
                                                                    </AlertDialogAction>
                                                                )}
                                                            </AlertDialogFooter>
                                                        </AlertDialogContent>
                                                    </AlertDialog>
                                                )}
                                                {!canWrite && !canDelete && (
                                                    <span className="text-xs text-muted-foreground">Read Only</span>
                                                )}
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </div>

            {/* Create / Edit Category Modal */}
            <Dialog
                open={isDialogOpen}
                onOpenChange={(nextOpen) => {
                    if (!nextOpen && isCropDialogOpen) return;
                    setIsDialogOpen(nextOpen);
                }}
            >
                <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>
                            {editingCategory ? 'Edit Category' : formData.parentId ? 'Create Subcategory' : 'Create Category'}
                        </DialogTitle>
                        <DialogDescription>
                            Configure category details, hierarchy placement, merchandising order, and storefront visibility.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-5 py-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label htmlFor="cat-name">Name <span className="text-destructive">*</span></Label>
                                <Input
                                    id="cat-name"
                                    value={formData.name}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setFormData((prev) => ({
                                            ...prev,
                                            name: val,
                                            ...(!editingCategory ? { slug: slugifyName(val) } : {}),
                                        }));
                                    }}
                                    placeholder="E.g. Headphones"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="cat-slug">Slug <span className="text-destructive">*</span></Label>
                                <Input
                                    id="cat-slug"
                                    value={formData.slug}
                                    onChange={(e) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
                                        }))
                                    }
                                    placeholder="headphones"
                                    className={formData.slug && !isSlugFormatValid ? 'border-destructive' : ''}
                                />
                                {formData.slug && !isSlugFormatValid && (
                                    <p className="text-[11px] text-destructive">
                                        Use lowercase letters, numbers, and single hyphens only.
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div className="space-y-2 md:col-span-2">
                                <Label>Parent Department</Label>
                                <Select
                                    value={formData.parentId || 'none'}
                                    onValueChange={(val) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            parentId: !val || val === 'none' ? null : val,
                                        }))
                                    }
                                    disabled={editingCategoryHasChildren}
                                >
                                    <SelectTrigger className="w-full">
                                        <SelectValue placeholder="Select parent department">
                                            {formData.parentId && formData.parentId !== 'none'
                                                ? categories.find((c) => c.id === formData.parentId)?.name || formData.parentId
                                                : 'None (Root Department)'}
                                        </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent alignItemWithTrigger={false} sideOffset={4}>
                                        <SelectItem value="none">None (Root Department)</SelectItem>
                                        {availableParentCategories.map((cat) => (
                                            <SelectItem key={cat.id} value={cat.id}>
                                                {cat.name}{!cat.isActive ? ' (Draft)' : ''}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <p className="text-xs text-muted-foreground">
                                    {editingCategoryHasChildren
                                        ? 'This department has subcategories and must remain a root department.'
                                        : 'Assigning a parent creates a 2-level subcategory.'}
                                </p>
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="cat-order">Display Order</Label>
                                <Input
                                    id="cat-order"
                                    type="number"
                                    min={0}
                                    max={9999}
                                    step={1}
                                    value={formData.displayOrder}
                                    onChange={(e) => setFormData((prev) => ({ ...prev, displayOrder: e.target.value }))}
                                    className={!isDisplayOrderValid ? 'border-destructive' : ''}
                                />
                                <p className="text-xs text-muted-foreground">
                                    Lower shows first.
                                </p>
                            </div>
                        </div>

                        {/* Storefront Visibility Toggle */}
                        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
                            <div className="space-y-0.5">
                                <Label htmlFor="cat-visible-switch" className="text-sm font-medium cursor-pointer">
                                    Visible on Storefront
                                </Label>
                                <p className="text-xs text-muted-foreground">
                                    {!formData.parentId
                                        ? 'Hiding a root department also hides its subcategories and products on the storefront.'
                                        : 'Draft subcategories stay hidden from shoppers until published.'}
                                </p>
                            </div>
                            <button
                                id="cat-visible-switch"
                                type="button"
                                role="switch"
                                aria-checked={formData.isActive}
                                onClick={() => setFormData((prev) => ({ ...prev, isActive: !prev.isActive }))}
                                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                    formData.isActive ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                                }`}
                            >
                                <span
                                    className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background shadow-sm ring-0 transition-transform ${
                                        formData.isActive ? 'translate-x-5' : 'translate-x-0'
                                    }`}
                                />
                            </button>
                        </div>

                        {/* Attribute Template */}
                        <div className="space-y-2.5">
                            <Label>Attribute Template</Label>
                            {formData.attributeTemplate.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                    {formData.attributeTemplate.map((attr) => (
                                        <Badge key={attr} variant="secondary" className="px-2.5 py-1 text-xs font-normal">
                                            {attr}
                                            <button
                                                type="button"
                                                onClick={() => removeAttribute(attr)}
                                                className="ml-1.5 rounded-full hover:bg-muted focus:outline-none cursor-pointer"
                                                aria-label={`Remove ${attr}`}
                                            >
                                                <X className="w-3 h-3 hover:text-destructive transition-colors" />
                                            </button>
                                        </Badge>
                                    ))}
                                </div>
                            )}
                            <div className="flex gap-2">
                                <Input
                                    value={attributeInput}
                                    onChange={(e) => setAttributeInput(e.target.value)}
                                    onKeyDown={handleAddAttribute}
                                    placeholder="Type attribute and press Enter (e.g. Brand, Color, Size)"
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={commitAttributeInput}
                                    disabled={!attributeInput.trim()}
                                >
                                    Add
                                </Button>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                Pre-populates attribute keys when creating products in this category.
                            </p>
                        </div>

                        {/* Category Image Dropzone (16:9 preview + Crop / Replace / Remove) */}
                        <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <Label>Category Image</Label>
                                <span className="text-[11px] text-muted-foreground">
                                    16:9 ratio for Mega Menu cards
                                </span>
                            </div>
                            {activePreviewSrc ? (
                                <div
                                    className="rounded-xl border border-border overflow-hidden bg-muted/20"
                                    onDrop={handleDrop}
                                    onDragOver={handleDragOver}
                                >
                                    <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                            src={activePreviewSrc}
                                            alt="Category 16:9 preview"
                                            className="absolute inset-0 w-full h-full object-cover"
                                        />
                                    </div>
                                    <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-border/60 bg-background/80">
                                        <span className="text-xs text-muted-foreground truncate">
                                            {imageFile ? 'Cropped (16:9) — ready to save' : 'Current category image'}
                                        </span>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-7 px-2.5 text-xs"
                                                onClick={handleOpenReCrop}
                                            >
                                                <Crop className="w-3.5 h-3.5 mr-1" />
                                                Re-crop
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-7 px-2.5 text-xs"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    fileInputRef.current?.click();
                                                }}
                                            >
                                                <UploadCloud className="w-3.5 h-3.5 mr-1" />
                                                Replace
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                                                onClick={handleRemoveImage}
                                            >
                                                <Trash2 className="w-3.5 h-3.5 mr-1" />
                                                Remove
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div
                                    className="border-2 border-dashed border-border rounded-xl p-8 min-h-[160px] hover:bg-muted/50 cursor-pointer transition-colors relative flex flex-col items-center justify-center text-center overflow-hidden"
                                    onClick={() => fileInputRef.current?.click()}
                                    onDrop={handleDrop}
                                    onDragOver={handleDragOver}
                                >
                                    <div className="flex flex-col items-center text-muted-foreground">
                                        <UploadCloud className="w-10 h-10 mb-3 opacity-50" />
                                        <p className="text-sm font-medium">Click or drag image to upload &amp; crop</p>
                                        <p className="text-xs mt-1 opacity-75">PNG, JPG, WebP or GIF (max. 5MB)</p>
                                    </div>
                                </div>
                            )}

                            <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                className="hidden"
                                ref={fileInputRef}
                                onChange={(e) => {
                                    handleSelectFile(e.target.files?.[0]);
                                    e.target.value = '';
                                }}
                            />
                        </div>
                    </div>
                    <DialogFooter className="pt-2">
                        <Button variant="outline" onClick={() => setIsDialogOpen(false)} disabled={isSaving}>
                            Cancel
                        </Button>
                        <Button onClick={handleSave} disabled={!isFormValid || isSaving}>
                            {isSaving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {isSaving ? 'Saving...' : 'Save Category'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* 16:9 Interactive Category Image Cropper */}
            <CategoryImageCropDialog
                open={isCropDialogOpen}
                onOpenChange={(open) => {
                    setIsCropDialogOpen(open);
                    if (!open) {
                        setPendingCropFile(null);
                        setReCropRemoteUrl(null);
                    }
                }}
                imageSrc={pendingCropObjectUrl || reCropRemoteUrl}
                originalFileName={pendingCropFile?.name || `${formData.slug || 'category'}.webp`}
                originalMimeType={
                    pendingCropFile?.type ||
                    (reCropRemoteUrl && /\.(png|webp)(\?|$)/i.test(reCropRemoteUrl)
                        ? 'image/webp'
                        : 'image/jpeg')
                }
                onConfirm={handleCropConfirm}
            />
        </div>
    );
}
