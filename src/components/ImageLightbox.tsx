"use client";

import { useEffect, useRef, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, X } from "lucide-react";

// 이 창은 할 일 줄(끌 수 있는 줄) 안에서 열린다. portal 이라도 React 이벤트는 그 줄로 올라가므로, 끌기가 시작되지 않게 막는다.
const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 첨부 그림 크게 보기. Esc·바깥(어두운 바탕)을 누르면 닫힌다. 열리면 닫기 단추에 초점, 닫히면 onClose 가 초점을 돌려준다.
 * 끌기 중인 줄(transform)에 갇히지 않게 body 에 그린다.
 */
export function ImageLightbox({ src, name, onClose }: { src: string; name: string; onClose(): void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const backdropPress = useRef(false);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    // 초점이 창 밖(body 등)에 있을 때의 Esc.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="modal-backdrop image-lightbox"
      role="presentation"
      // 바탕에서 눌러 바탕에서 뗀 것만 닫는다(그림 위에서 눌러 끌다가 바탕에서 뗀 것은 닫지 않는다).
      onPointerDown={(event) => { event.stopPropagation(); backdropPress.current = event.target === event.currentTarget; }}
      onTouchStart={stop}
      onKeyDown={(event) => {
        // 줄의 끌기 키(Enter·Space)로 올라가지 않게 막는다. React 의 stopPropagation 은 원래 이벤트도 멈춰 window 의 Esc 듣기에
        // 닿지 않으므로, 초점이 이 창 안에 있을 때의 Esc 는 여기서 닫는다.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (backdropPress.current && event.target === event.currentTarget) onClose();
      }}
    >
      <figure className="image-lightbox-figure" role="dialog" aria-modal="true" aria-label={`이미지 크게 보기: ${name}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- 권한 확인이 필요한 /api/files 그림이라 next/image 최적화를 거치지 않는다. */}
        <img src={src} alt={name} />
        <figcaption>
          <span>{name}</span>
          <a href={src} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" /> 원본 열기</a>
        </figcaption>
      </figure>
      <button ref={closeRef} type="button" className="modal-close image-lightbox-close" aria-label="닫기" onClick={onClose}><X size={18} /></button>
    </div>,
    document.body,
  );
}
