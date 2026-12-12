"use client";

import React, { useState, useEffect } from "react";
import Image, { ImageProps } from "next/image";
import { ImageOff } from "lucide-react";

interface ImageWithFallbackProps extends Omit<ImageProps, "onError"> {
  fallbackIconClassName?: string;
  fallbackText?: string;
}

export function ImageWithFallback({
  src,
  alt,
  fallbackIconClassName = "w-12 h-12 text-muted-foreground opacity-30",
  fallbackText,
  ...props
}: ImageWithFallbackProps) {
  const [error, setError] = useState(false);

  // Reset error state if src changes
  useEffect(() => {
    setError(false);
  }, [src]);

  const isFill = props.fill;
  const containerClasses = [
    "flex flex-col items-center justify-center bg-zinc-100 dark:bg-zinc-800 overflow-hidden",
    isFill ? "absolute inset-0 w-full h-full" : "",
    props.className || ""
  ].filter(Boolean).join(" ");

  if (error || !src) {
    return (
      <div className={containerClasses}>
        <ImageOff className={fallbackIconClassName} />
        {fallbackText && (
          <span className="mt-2 text-xs text-muted-foreground opacity-50 font-medium">
            {fallbackText}
          </span>
        )}
      </div>
    );
  }

  return (
    <Image 
      src={src} 
      alt={alt} 
      onError={() => setError(true)} 
      {...props} 
    />
  );
}
