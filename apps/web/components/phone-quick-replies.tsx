import type { RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { useRequirementDraft } from '@/lib/use-requirement-draft';

const suggestions = [
  ['Continue', 'Please continue with the remaining work.'],
  ['Recheck', 'Please recheck the changes against the requirements and report any remaining issues.'],
  ['Add tests', 'Please add regression tests for these changes and run them.'],
  ['Summarize', 'Please summarize progress, blockers, and what remains to be done.'],
] as const;

export function PhoneQuickReplies({ apiUrl, id, busy, inputRef, mode }: {
  apiUrl: string;
  id: string;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  mode: 'inline' | 'extra' | 'all';
}) {
  const { t } = useI18n();
  const { draft, ready, updateDraft } = useRequirementDraft(apiUrl, id);
  const choices = mode === 'inline' ? suggestions.slice(0, 2) : mode === 'extra' ? suggestions.slice(2) : suggestions;
  function insert(text: string) {
    const message = draft.message ? draft.message + (draft.message.endsWith('\n') ? '' : '\n') + text : text;
    updateDraft({ ...draft, message });
    inputRef.current?.focus({ preventScroll: true });
    window.requestAnimationFrame(() => inputRef.current?.setSelectionRange(message.length, message.length));
  }
  return (
    <fieldset aria-label={t('Quick replies')}
      className={mode === 'inline' ? 'flex min-w-0 gap-2' : 'grid w-full grid-cols-2 gap-2'}>
      {choices.map(([label, text]) => (
        <Button key={label} type="button" variant="outline" className="px-2 text-sm"
          disabled={!ready || busy} onClick={() => insert(t(text))}>
          {t(label)}
        </Button>
      ))}
    </fieldset>
  );
}
