'use client';

import React, { useCallback } from 'react';
import { useDropzone } from 'react-dropzone';
import { X, ArrowLeft, ArrowRight, Image as ImageIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export type MixedImage = string | File;

interface ImageUploaderProps {
    images: MixedImage[];
    onChange: (images: MixedImage[]) => void;
    maxImages?: number;
}

export function ImageUploader({ images, onChange, maxImages = 5 }: ImageUploaderProps) {
    const onDrop = useCallback((acceptedFiles: File[]) => {
        const total = images.length + acceptedFiles.length;
        if (total > maxImages) {
            alert(`You can only upload up to ${maxImages} images.`);
            return;
        }
        onChange([...images, ...acceptedFiles]);
    }, [images, onChange, maxImages]);

    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        accept: {
            'image/jpeg': [],
            'image/png': [],
            'image/webp': []
        },
        maxSize: 5 * 1024 * 1024
    });

    const removeImage = (index: number) => {
        const newImages = [...images];
        newImages.splice(index, 1);
        onChange(newImages);
    };

    const moveImage = (index: number, direction: 'left' | 'right') => {
        if (direction === 'left' && index === 0) return;
        if (direction === 'right' && index === images.length - 1) return;
        
        const newImages = [...images];
        const targetIndex = direction === 'left' ? index - 1 : index + 1;
        const temp = newImages[targetIndex];
        newImages[targetIndex] = newImages[index];
        newImages[index] = temp;
        onChange(newImages);
    };

    return (
        <div className="space-y-4">
            <div 
                {...getRootProps()} 
                className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
                    isDragActive ? 'border-primary bg-primary/10' : 'border-muted-foreground/25 hover:border-primary/50'
                }`}
            >
                <input {...getInputProps()} />
                <ImageIcon className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
                <p className="text-sm text-muted-foreground">
                    Drag & drop some images here, or click to select files
                </p>
                <p className="text-xs text-muted-foreground mt-2">
                    Max {maxImages} images (JPEG, PNG, WebP) up to 5MB each
                </p>
            </div>

            {images.length > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                    {images.map((img, idx) => {
                        const url = typeof img === 'string' ? img : URL.createObjectURL(img);
                        return (
                            <div key={idx} className="relative group rounded-md border aspect-square overflow-hidden bg-muted">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={url} alt={`Product ${idx}`} className="object-cover w-full h-full" />
                                
                                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2">
                                    <div className="flex gap-2">
                                        <Button 
                                            type="button" 
                                            size="icon" 
                                            variant="secondary" 
                                            className="h-8 w-8" 
                                            disabled={idx === 0}
                                            onClick={(e) => { e.stopPropagation(); moveImage(idx, 'left'); }}
                                        >
                                            <ArrowLeft className="h-4 w-4" />
                                        </Button>
                                        <Button 
                                            type="button" 
                                            size="icon" 
                                            variant="destructive" 
                                            className="h-8 w-8"
                                            onClick={(e) => { e.stopPropagation(); removeImage(idx); }}
                                        >
                                            <X className="h-4 w-4" />
                                        </Button>
                                        <Button 
                                            type="button" 
                                            size="icon" 
                                            variant="secondary" 
                                            className="h-8 w-8" 
                                            disabled={idx === images.length - 1}
                                            onClick={(e) => { e.stopPropagation(); moveImage(idx, 'right'); }}
                                        >
                                            <ArrowRight className="h-4 w-4" />
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
