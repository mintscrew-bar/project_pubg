"use client";

import { cn } from "@/lib/utils";
import { X } from "lucide-react";
import { useEffect, useCallback, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  acquireBodyScrollLock,
  releaseBodyScrollLock,
} from "@/lib/body-scroll-lock";
import { useResetOn } from "@/hooks/useResetOn";

const openModalStack: symbol[] = [];

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl" | "full";
  className?: string;
  showCloseButton?: boolean;
  /** true면 배경 클릭 및 ESC로 닫히지 않음 */
  disableBackdropClose?: boolean;
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  size = "md",
  className,
  showCloseButton = true,
  disableBackdropClose = false,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const modalInstanceRef = useRef(Symbol("modal"));

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (openModalStack.at(-1) !== modalInstanceRef.current) return;

      if (event.key === "Escape" && !disableBackdropClose) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter(
        (element) =>
          !element.hasAttribute("inert") &&
          element.getAttribute("aria-hidden") !== "true",
      );

      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (
        event.shiftKey &&
        (active === first || !dialogRef.current?.contains(active))
      ) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [disableBackdropClose],
  );

  useEffect(() => {
    if (!isOpen) return;

    const modalInstance = modalInstanceRef.current;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    openModalStack.push(modalInstance);
    document.addEventListener("keydown", handleKeyDown);
    acquireBodyScrollLock(modalInstance);

    const focusTarget =
      dialogRef.current?.querySelector<HTMLElement>(
        "[autofocus], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)",
      ) ??
      dialogRef.current?.querySelector<HTMLElement>(
        "button:not(:disabled), a[href]",
      );
    (focusTarget ?? dialogRef.current)?.focus();

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const stackIndex = openModalStack.lastIndexOf(modalInstance);
      if (stackIndex >= 0) openModalStack.splice(stackIndex, 1);
      releaseBodyScrollLock(modalInstance);
      previousFocusRef.current?.focus();
    };
  }, [isOpen, handleKeyDown]);

  if (!isOpen) return null;

  const sizeStyles = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    full: "max-w-4xl",
  };

  const modalContent = (
    <div
      data-app-overlay
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
    >
      {/* Backdrop — 흐림(backdrop-blur)은 쓰지 않는다. 뒤에 움직이는 그림(카드 장식 등)이 있으면
          브라우저가 프레임마다 화면 전체를 다시 흐려 큰 창에서 버벅인다. 대신 조금 더 어둡게 덮는다. */}
      <div
        className="absolute inset-0 bg-black/75 animate-fade-in"
        onClick={disableBackdropClose ? undefined : onClose}
        aria-hidden="true"
      />

      {/* Modal */}
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[calc(100dvh-1rem)] w-full flex-col bg-bg-secondary border border-bg-tertiary rounded-xl shadow-2xl animate-scale-in outline-none sm:max-h-[90vh]",
          sizeStyles[size],
          className,
        )}
      >
        {/* Header */}
        {(title || showCloseButton) && (
          <div className="flex items-center justify-between p-4 border-b border-bg-tertiary flex-shrink-0">
            {title && (
              <h2
                id={titleId}
                className="text-base sm:text-xl font-semibold text-text-primary"
              >
                {title}
              </h2>
            )}
            {showCloseButton && (
              <button
                onClick={onClose}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                aria-label="모달 닫기"
              >
                <X className="h-5 w-5" />
              </button>
            )}
          </div>
        )}

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 overscroll-contain">
          {children}
        </div>
      </div>
    </div>
  );

  if (typeof window === "undefined") return null;

  return createPortal(modalContent, document.body);
}

interface ConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** dontAskAgainLabel을 쓰면 체크 여부가 인자로 전달된다 */
  onConfirm: (dontAskAgain?: boolean) => void;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "warning" | "default";
  isLoading?: boolean;
  /** "다시 보지 않기" 체크박스 라벨 — 지정하면 체크박스가 표시된다 */
  dontAskAgainLabel?: string;
}

export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = "확인",
  cancelText = "취소",
  variant = "default",
  isLoading = false,
  dontAskAgainLabel,
}: ConfirmModalProps) {
  // 열 때마다 체크 상태 초기화 — 이전에 켜둔 체크가 남지 않게(효과 없이 — useResetOn)
  const [dontAskAgain, setDontAskAgain] = useResetOn(false, isOpen);

  const confirmButtonStyles = {
    danger: "bg-accent-danger hover:bg-accent-danger/90",
    warning: "bg-accent-warning hover:bg-accent-warning/90",
    default: "bg-accent-primary hover:bg-accent-hover",
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm">
      <p
        className={cn(
          "text-text-secondary",
          dontAskAgainLabel ? "mb-3" : "mb-6",
        )}
      >
        {message}
      </p>
      {dontAskAgainLabel && (
        <label className="mb-6 flex cursor-pointer select-none items-center gap-2 text-sm text-text-secondary">
          <input
            type="checkbox"
            checked={dontAskAgain}
            onChange={(event) => setDontAskAgain(event.target.checked)}
            className="accent-accent-primary"
          />
          {dontAskAgainLabel}
        </label>
      )}
      <div className="flex gap-3 justify-end">
        <button
          onClick={onClose}
          className="px-4 py-2 bg-bg-tertiary hover:bg-bg-elevated text-text-primary rounded-lg transition-colors"
          disabled={isLoading}
        >
          {cancelText}
        </button>
        <button
          onClick={() => onConfirm(dontAskAgain)}
          className={cn(
            "px-4 py-2 text-white rounded-lg transition-colors disabled:opacity-50",
            confirmButtonStyles[variant],
          )}
          disabled={isLoading}
        >
          {isLoading ? "처리 중..." : confirmText}
        </button>
      </div>
    </Modal>
  );
}
