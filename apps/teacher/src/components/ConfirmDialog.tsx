import { useId } from 'react';
import Modal from './Modal';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Disable both actions while the confirmed action is in flight. */
  busy?: boolean;
  /** Confirm-button label while busy, e.g. "Starting kiosk…". */
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel',
  danger = true, busy = false, busyLabel, onConfirm, onCancel,
}: ConfirmDialogProps) {
  const messageId = useId();
  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onCancel(); }}
      title={title}
      size="sm"
      hideClose={busy}
      describedById={messageId}
    >
      <p id={messageId} className="text-sm text-gray-600 mb-5 leading-relaxed whitespace-pre-line">{message}</p>
      <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
        {/* Cancel is the safe default and receives initial focus. */}
        <button data-autofocus className="btn-ghost min-h-[44px]" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
        <button
          className={`${danger ? 'btn-danger' : 'btn-primary'} min-h-[44px]`}
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={onConfirm}
        >
          {busy && busyLabel ? busyLabel : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
