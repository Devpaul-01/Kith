import{forwardRef,InputHTMLAttributes,useState,useId}from'react';import{Eye,EyeOff,Check,Circle}from'lucide-react';import{cn}from'@/utils/cn';import{usePasswordStrength,getPasswordRules}from'@/hooks/usePasswordStrength';
interface Props extends InputHTMLAttributes<HTMLInputElement>{label?:string;error?:string;showStrength?:boolean;showRules?:boolean;}
export const PasswordInput=forwardRef<HTMLInputElement,Props>(({label,error,showStrength,showRules,className,value,id,...props},ref)=>{
  const[show,setShow]=useState(false);
  const strength=usePasswordStrength(typeof value==='string'?value:'');
  const sc={weak:'bg-danger',medium:'bg-warning',strong:'bg-success'};
  const sw={weak:'w-1/3',medium:'w-2/3',strong:'w-full'};
  const generatedId=useId();
  const inputId=id??generatedId;
  const rulesId=`${inputId}-rules`;
  const rules=getPasswordRules(typeof value==='string'?value:'');
  const touched=typeof value==='string'&&value.length>0;
  return(
    <div className="flex flex-col gap-1.5">
      {label&&<label htmlFor={inputId} className="text-sm font-medium text-text-primary">{label}</label>}
      <div className="relative">
        <input ref={ref} id={inputId} aria-invalid={error?true:undefined} aria-describedby={[showRules?rulesId:null,error?`${inputId}-error`:null].filter(Boolean).join(' ')||undefined} type={show?'text':'password'} value={value} className={cn('w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm pr-12 text-text-primary bg-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all',error?'border-danger focus:ring-danger':'border-border',className)} {...props}/>
        <button type="button" aria-label={show?'Hide password':'Show password'} aria-pressed={show} onClick={()=>setShow(s=>!s)} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">{show?<EyeOff size={16} aria-hidden="true"/>:<Eye size={16} aria-hidden="true"/>}</button>
      </div>
      {showRules&&(<ul id={rulesId} aria-label="Password requirements" className="space-y-0.5">{rules.map(r=>(<li key={r.id} data-met={r.met} className={cn('flex items-center gap-1.5 text-xs',r.met?'text-success-text':touched?'text-text-primary':'text-text-secondary')}>{r.met?<Check size={12} aria-hidden="true"/>:<Circle size={12} aria-hidden="true"/>}<span>{r.label}<span className="sr-only">{r.met?' — met':' — not met yet'}</span></span></li>))}</ul>)}
      {!showRules&&showStrength&&typeof value==='string'&&value.length>0&&(<div className="space-y-1"><div className="h-1 bg-slate-100 rounded-full overflow-hidden"><div className={cn('h-full rounded-full transition-all duration-300',sc[strength],sw[strength])}/></div><p className="text-xs text-text-secondary capitalize">{strength} password</p></div>)}
      {error&&<p id={`${inputId}-error`} role="alert" className="text-xs text-danger-text">{error}</p>}
    </div>
  );
});
PasswordInput.displayName='PasswordInput';
