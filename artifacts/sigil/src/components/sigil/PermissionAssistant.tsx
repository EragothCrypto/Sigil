import { useId, useState } from 'react';
import { answerPermissionQuestion, PERMISSION_QUESTIONS, type EvidenceRef, type PermissionContext } from '@/lib/permission-assistant';

const label:Record<EvidenceRef,string>={record:'Recorded permission evidence',comparison:'Finalized comparison',
  source:'Historical incident source',guidance:'Permission review guidance'};
type Question=typeof PERMISSION_QUESTIONS[number][0];
export function localPermissionAssistantEnabled() {
  return import.meta.env.VITE_SIGIL_LOCAL_ASSISTANT === 'true' &&
    typeof window !== 'undefined' && window.location.hostname==='127.0.0.1';
}

export function PermissionAssistant({context,targets}:{context:PermissionContext;targets:Partial<Record<EvidenceRef,string>>}) {
  const [question,setQuestion]=useState<Question|null>(null);
  const answerId=useId();
  const result=question ? answerPermissionQuestion(context,question) : null;
  return <details className="permission-evidence border-t border-border pt-2 text-sm">
    <summary className="min-h-11 cursor-pointer py-2 font-semibold">Explain this permission</summary>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Evidence questions">
      {PERMISSION_QUESTIONS.map(([id,text])=><button key={id} type="button" aria-pressed={id===question} aria-controls={answerId}
        className="min-h-11 rounded-md border border-border px-3 py-1 text-left hover:bg-secondary aria-pressed:border-primary"
        onClick={()=>setQuestion(id)}>{text}</button>)}
    </div>
    <div id={answerId} role="status" className="mt-3 space-y-2 break-words">
      {result&&<>
        <p>{result.text}</p>
        {result.refs.some(ref=>targets[ref])&&<ul className="flex flex-wrap gap-x-4 gap-y-1">
          {result.refs.map(ref=>{
            const target=targets[ref];
            return target&&<li key={ref}><a href={`#${target}`} className="inline-flex min-h-8 items-center underline underline-offset-4"
              onClick={()=>{
                let element=document.getElementById(target);
                while (element) {
                  if (element instanceof HTMLDetailsElement) element.open=true;
                  element=element.parentElement?.closest('details')??null;
                }
              }}>{label[ref]}</a></li>;
          })}
        </ul>}
      </>}
    </div>
  </details>;
}
