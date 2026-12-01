import { useRef } from "react";
import { Plus } from "lucide-react";
import { useUpload } from "./UploadProvider";

interface Props {
  albumId?: string | null;
  label?: string;
  className?: string;
  /** A bare "+" glyph, for a compact phone toolbar. */
  iconOnly?: boolean;
}

export function UploadButton({ albumId = null, label = "Add pictures", className = "", iconOnly = false }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { addFiles } = useUpload();

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => {
          addFiles(e.target.files ?? [], { albumId });
          if (inputRef.current) inputRef.current.value = "";
        }}
      />
      {iconOnly ? (
        <button
          type="button"
          aria-label={label}
          className={`inline-flex items-center justify-center w-9 h-9 -mr-2 rounded-full text-accent active:opacity-50 ${className}`}
          onClick={() => inputRef.current?.click()}
        >
          <Plus className="w-6 h-6" strokeWidth={2} />
        </button>
      ) : (
        <button
          type="button"
          className={`btn btn-primary ${className}`}
          onClick={() => inputRef.current?.click()}
        >
          <Plus className="w-4 h-4 -ml-1" strokeWidth={2} />
          {label}
        </button>
      )}
    </>
  );
}
