import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button, Dialog } from '../../ui/components'
import { useStrings } from '../../ui/strings'

/**
 * The planning's "AI prompt" (product owner, 2026-11-22): the generated text, read-only, and a copy
 * button. Nothing leaves the browser; the user pastes it into a chatbot themselves.
 */
export function AiPromptDialog({ text, onClose }: { text: string | null; onClose: () => void }) {
  const { t } = useStrings()
  const area = useRef<HTMLTextAreaElement>(null)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copy !== 'copied') return
    const timer = setTimeout(() => setCopy('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copy])

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(text ?? '')
      setCopy('copied')
    } catch {
      area.current?.select()
      setCopy('failed')
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title={t('web_ai_title')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_close')}</Button>
          {text != null && (
            <Button
              variant="filled"
              icon={copy === 'copied' ? <Check size={18} /> : <Copy size={18} />}
              onClick={() => void copyText()}
              data-testid="aiPrompt.copy"
            >
              {t(copy === 'copied' ? 'web_ai_copied' : 'web_ai_copy')}
            </Button>
          )}
        </>
      }
    >
      {text == null
        ? <p>{t('web_ai_empty')}</p>
        : (
          <>
            <p className="ai-prompt__note">{t('web_ai_description')}</p>
            <textarea
              ref={area}
              className="ai-prompt__text"
              value={text}
              readOnly
              rows={16}
              spellCheck={false}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={t('web_ai_title')}
              data-testid="aiPrompt.text"
            />
            {copy === 'failed' && <p className="sell ai-prompt__note" role="alert">{t('web_ai_copy_failed')}</p>}
          </>
        )}
    </Dialog>
  )
}
