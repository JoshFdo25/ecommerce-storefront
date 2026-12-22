'use client';

import { useState, useRef, useCallback } from 'react';
import ReactCrop, {
  type Crop,
  type PixelCrop,
  centerCrop,
  makeAspectCrop,
  convertToPixelCrop,
} from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Crop as CropIcon, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';

const CATEGORY_ASPECT_RATIO = 16 / 9;
const MAX_OUTPUT_WIDTH = 1280;

interface CategoryImageCropDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  imageSrc: string | null;
  originalFileName?: string;
  originalMimeType?: string;
  onConfirm: (croppedFile: File) => void;
}

function createInitialAspectCrop(mediaWidth: number, mediaHeight: number): Crop {
  return centerCrop(
    makeAspectCrop(
      { unit: '%', width: 92 },
      CATEGORY_ASPECT_RATIO,
      mediaWidth,
      mediaHeight
    ),
    mediaWidth,
    mediaHeight
  );
}

async function exportCroppedFile(
  image: HTMLImageElement,
  pixelCrop: PixelCrop,
  originalFileName: string,
  originalMimeType: string
): Promise<File> {
  const scaleX = image.naturalWidth / image.width;
  const scaleY = image.naturalHeight / image.height;

  const sourceX = Math.max(0, Math.min(image.naturalWidth - 1, Math.round(pixelCrop.x * scaleX)));
  const sourceY = Math.max(0, Math.min(image.naturalHeight - 1, Math.round(pixelCrop.y * scaleY)));
  const sourceWidth = Math.max(
    1,
    Math.min(image.naturalWidth - sourceX, Math.round(pixelCrop.width * scaleX))
  );
  const sourceHeight = Math.max(
    1,
    Math.min(image.naturalHeight - sourceY, Math.round(pixelCrop.height * scaleY))
  );

  // Preserve crisp natural resolution up to 1280px wide without upscaling smaller uploads
  const targetWidth = Math.min(sourceWidth, MAX_OUTPUT_WIDTH);
  const targetHeight = Math.max(1, Math.round((targetWidth / sourceWidth) * sourceHeight));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image canvas context');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    image,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    0,
    0,
    targetWidth,
    targetHeight
  );

  const preserveAlpha =
    originalMimeType === 'image/png' || originalMimeType === 'image/webp';
  const outputMime = preserveAlpha ? 'image/png' : 'image/jpeg';
  const outputExt = preserveAlpha ? 'png' : 'jpg';
  const baseName = originalFileName.replace(/\.[^/.]+$/, '') || 'category-image';

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (!result) {
          reject(new Error('Failed to export cropped image'));
          return;
        }
        resolve(result);
      },
      outputMime,
      preserveAlpha ? undefined : 0.92
    );
  });

  return new File([blob], `${baseName}-cropped.${outputExt}`, {
    type: outputMime,
    lastModified: Date.now(),
  });
}

interface CropDialogBodyProps {
  imageSrc: string;
  originalFileName: string;
  originalMimeType: string;
  onConfirm: (croppedFile: File) => void;
  onClose: () => void;
}

function CropDialogBody({
  imageSrc,
  originalFileName,
  originalMimeType,
  onConfirm,
  onClose,
}: CropDialogBodyProps) {
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop>();
  const [isProcessing, setIsProcessing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  const initCenteredCrop = useCallback((width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    const initial = createInitialAspectCrop(width, height);
    setCrop(initial);
    setCompletedCrop(convertToPixelCrop(initial, width, height));
  }, []);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    setLoadError(false);
    const { width, height } = e.currentTarget;
    initCenteredCrop(width, height);
  };

  const handleImageError = () => {
    setLoadError(true);
    setCrop(undefined);
    setCompletedCrop(undefined);
  };

  const handleResetCrop = () => {
    if (!imgRef.current || loadError) return;
    const { width, height } = imgRef.current;
    initCenteredCrop(width, height);
  };

  const handleApplyCrop = async () => {
    if (!imgRef.current || !completedCrop || completedCrop.width < 10 || completedCrop.height < 10) {
      toast.error('Please select a valid crop region.');
      return;
    }

    setIsProcessing(true);
    try {
      const croppedFile = await exportCroppedFile(
        imgRef.current,
        completedCrop,
        originalFileName,
        originalMimeType
      );
      onConfirm(croppedFile);
      onClose();
    } catch (error) {
      console.error('Category image crop failed:', error);
      toast.error(
        'Could not crop this image. If re-cropping an existing image, please upload a fresh file.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <>
      <div className="flex flex-col items-center justify-center rounded-xl border border-border/60 bg-muted/40 p-4 overflow-hidden min-h-[220px]">
        {loadError ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-muted-foreground">
            <AlertTriangle className="w-8 h-8 text-amber-500" />
            <p className="text-sm font-medium text-foreground">Could not load image for cropping</p>
            <p className="text-xs max-w-sm">
              Try replacing it with a fresh image file from your device.
            </p>
          </div>
        ) : (
          <ReactCrop
            crop={crop}
            onChange={(_, percentCrop) => setCrop(percentCrop)}
            onComplete={(pixelCrop) => setCompletedCrop(pixelCrop)}
            aspect={CATEGORY_ASPECT_RATIO}
            minWidth={60}
            ruleOfThirds
            className="max-h-[55vh]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imgRef}
              src={imageSrc}
              alt="Crop preview"
              crossOrigin={imageSrc.startsWith('http') ? 'anonymous' : undefined}
              onLoad={handleImageLoad}
              onError={handleImageError}
              className="max-h-[55vh] w-auto max-w-full object-contain select-none"
            />
          </ReactCrop>
        )}
      </div>

      <DialogFooter className="flex-row items-center justify-between sm:justify-between gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleResetCrop}
          disabled={isProcessing || loadError || !completedCrop}
        >
          <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
          Reset Frame
        </Button>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isProcessing}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleApplyCrop}
            disabled={isProcessing || loadError || !completedCrop}
          >
            {isProcessing && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            {isProcessing ? 'Cropping...' : 'Apply Crop'}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

export function CategoryImageCropDialog({
  open,
  onOpenChange,
  imageSrc,
  originalFileName = 'category-image',
  originalMimeType = 'image/jpeg',
  onConfirm,
}: CategoryImageCropDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[680px] max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CropIcon className="w-4 h-4" />
            Crop Category Image (16:9)
          </DialogTitle>
          <DialogDescription>
            Drag or resize the frame to choose how this image appears in Mega Menu and category cards.
          </DialogDescription>
        </DialogHeader>

        {open && imageSrc ? (
          <CropDialogBody
            key={imageSrc}
            imageSrc={imageSrc}
            originalFileName={originalFileName}
            originalMimeType={originalMimeType}
            onConfirm={onConfirm}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <div className="h-48 flex items-center justify-center text-sm text-muted-foreground">
            No image loaded
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
