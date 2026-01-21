import { useEffect, useMemo, useState } from "react";

type Props = {
  src: string;
  alt: string;
  className?: string;
  /** If true, attempts to remove the baked checkerboard background by turning near-white pixels transparent. */
  removeCheckerboard?: boolean;
};

function hashKey(input: string) {
  // Small stable cache key; avoids storing full data URLs in state between refreshes.
  let h = 0;
  for (let i = 0; i < input.length; i++) h = (h * 31 + input.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

export function BGBadgeImage({
  src,
  alt,
  className,
  removeCheckerboard = true,
}: Props) {
  const cacheKey = useMemo(() => `bg_badge_processed_${hashKey(src)}`, [src]);
  const [processedSrc, setProcessedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!removeCheckerboard) {
      setProcessedSrc(null);
      return;
    }

    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      setProcessedSrc(cached);
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (cancelled) return;

      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imageData.data;

      // Heuristic: the baked checkerboard is very light gray/white with low chroma.
      // We convert near-white / near-lightgray pixels to transparent.
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];

        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const chroma = max - min;

        const isVeryLight = max >= 235;
        const isLightGray = max >= 222 && max <= 250;
        const isLowChroma = chroma <= 10;

        if ((isVeryLight || isLightGray) && isLowChroma) {
          d[i + 3] = 0;
        }
      }

      ctx.putImageData(imageData, 0, 0);
      const out = canvas.toDataURL("image/png");
      try {
        localStorage.setItem(cacheKey, out);
      } catch {
        // ignore quota errors
      }
      setProcessedSrc(out);
    };
    img.src = src;

    return () => {
      cancelled = true;
    };
  }, [src, cacheKey, removeCheckerboard]);

  return (
    <img
      src={processedSrc ?? src}
      alt={alt}
      className={className}
      loading="eager"
      fetchPriority="high"
      decoding="async"
      draggable={false}
    />
  );
}
