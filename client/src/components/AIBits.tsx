// Small display pieces for AI results (badge, citation links).

/** Marks a result as AI-made, and as mock (fixed test output) when it came from AI_MODE=mock. */
export function AIBadge({ mock }: { mock: boolean }) {
  return (
    <span
      className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-800 ring-1 ring-violet-200 ring-inset"
      title={mock ? 'תוצאה קבועה של מצב דמה (AI_MODE=mock), לא של מודל אמיתי' : 'הצעה של עוזר אוטומטי; בדקו לפני שימוש'}
      data-ai-mock={mock ? 'true' : 'false'}
    >
      {mock ? 'AI · דמה' : 'AI'}
    </span>
  )
}

/** Links to the cited messages on the page (each message has id="message-<id>"). */
export function Citations({ ids }: { ids: number[] }) {
  if (ids.length === 0) return null
  return (
    <span className="text-xs text-muted-foreground">
      {' '}
      (לפי הודעה{ids.length > 1 ? 'ות' : ''}{' '}
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && ', '}
          <a href={`#message-${id}`} className="text-blue-700 hover:underline">
            #{id}
          </a>
        </span>
      ))}
      )
    </span>
  )
}
