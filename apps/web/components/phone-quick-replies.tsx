import type { RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { useRequirementDraft } from '@/lib/use-requirement-draft';

const suggestions = [
  ['Add tests', 'Please add regression tests for these changes and run them.'],
  ['Summarize', 'Please summarize progress, blockers, and what remains to be done.'],
] as const;

export function PhoneQuickReplies({ apiUrl, id, busy, inputRef }: {
  apiUrl: string;
  id: string;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t } = useI18n();
  const { draft, ready, updateDraft } = useRequirementDraft(apiUrl, id);
  function insert(text: string) {
    const message = draft.message ? draft.message + (draft.message.endsWith('\n') ? '' : '\n') + text : text;
    updateDraft({ ...draft, message });
    inputRef.current?.focus({ preventScroll: true });
    window.requestAnimationFrame(() => inputRef.current?.setSelectionRange(message.length, message.length));
  }
  return (
    <fieldset aria-label={t('Quick replies')} className="grid w-full grid-cols-2 gap-2">
      {suggestions.map(([label, text]) => (
        <Button key={label} type="button" variant="outline" className="px-2 text-sm"
          disabled={!ready || busy} onClick={() => insert(t(text))}>
          {t(label)}
        </Button>
      ))}
    </fieldset>
  );
}
