import Image from "next/image";
import Link from "next/link";

/** 로고 심볼 + "WZ todo". compact 면 심볼만 보인다. 심볼은 앱 아이콘(src/app/icon.svg)과 같은 그림이다. */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label="WZ todo 처음 화면">
      <Image className="brand-mark" src="/icon.svg" alt="" width={40} height={40} unoptimized />
      {!compact && (
        <span className="brand-copy">
          <strong>WZ todo</strong>
        </span>
      )}
    </Link>
  );
}
