"use client";

import {
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { ImagePlus, LoaderCircle, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  assertFacadeImageFile,
  FACADE_IMAGE_ACCEPT,
  FacadeImageError,
  pickImageFromDataTransfer,
} from "@/lib/facade-image";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { installationClient } from "../../_lib/installation-client";

const MAX_PHOTOS = 8;

interface InstallationFacadePhotosFieldProps {
  urls: string[];
  onChange: (urls: string[]) => void;
  disabled?: boolean;
}

export const InstallationFacadePhotosField = ({
  urls,
  onChange,
  disabled = false,
}: InstallationFacadePhotosFieldProps) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const handleRemove = (index: number) => {
    onChange(urls.filter((_, i) => i !== index));
  };

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (!files.length || disabled || isUploading) return;
      const remaining = MAX_PHOTOS - urls.length;
      if (remaining <= 0) {
        toast.error(`Máximo ${MAX_PHOTOS} fotos de fachada`);
        return;
      }

      const selected = files.slice(0, remaining);
      setIsUploading(true);
      try {
        const uploaded: string[] = [];
        for (const file of selected) {
          assertFacadeImageFile(file);
          const url = await installationClient.uploadFacade(file);
          uploaded.push(url);
        }
        onChange([...urls, ...uploaded]);
      } catch (error) {
        toast.error(
          error instanceof FacadeImageError
            ? error.message
            : error instanceof Error
              ? error.message
              : "No se subió la foto de fachada",
        );
      } finally {
        setIsUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [disabled, isUploading, onChange, urls],
  );

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    void handleUploadFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const files = Array.from(event.dataTransfer.files || []).filter((file) =>
      file.type.toLowerCase().startsWith("image/"),
    );
    void handleUploadFiles(files);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    fileInputRef.current?.click();
  };

  return (
    <div className="space-y-3">
      {urls.length > 0 ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {urls.map((url, index) => (
            <div
              key={`${url}-${index}`}
              className="relative overflow-hidden rounded-lg border border-crm-border bg-crm-muted/30">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt={`Fachada ${index + 1}`}
                className="aspect-video w-full object-cover"
              />
              <Button
                type="button"
                size="icon"
                variant="secondary"
                className="absolute right-1 top-1 size-7"
                disabled={disabled || isUploading}
                aria-label={`Quitar foto ${index + 1}`}
                onClick={() => handleRemove(index)}>
                <X className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label="Subir fotos de fachada"
        aria-disabled={disabled || isUploading || urls.length >= MAX_PHOTOS}
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (disabled || isUploading || urls.length >= MAX_PHOTOS) return;
          fileInputRef.current?.click();
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition",
          isDragging
            ? "border-crm-accent bg-crm-accent/10"
            : "border-crm-border bg-crm-muted/20",
          (disabled || isUploading || urls.length >= MAX_PHOTOS) &&
            "cursor-not-allowed opacity-60",
        )}>
        {isUploading ? (
          <LoaderCircle className="size-5 animate-spin text-crm-accent" />
        ) : (
          <ImagePlus className={`size-5 ${CRM_SURFACES.textMuted}`} />
        )}
        <div>
          <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
            Fotos de fachada
          </p>
          <p className={`mt-1 text-xs ${CRM_SURFACES.textMuted}`}>
            Arrastra, pega o selecciona hasta {MAX_PHOTOS} imágenes (JPG, PNG,
            WebP).
          </p>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept={FACADE_IMAGE_ACCEPT}
        multiple
        className="hidden"
        disabled={disabled || isUploading}
        onChange={handleFileChange}
      />
    </div>
  );
};
