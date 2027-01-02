import{cn}from'@/utils/cn';import{forwardRef,useId,TextareaHTMLAttributes}from'react';
interface Props extends TextareaHTMLAttributes<HTMLTextAreaElement>{label?:string;error?:string;hint?:string;}
export const Textarea=forwardRef<HTMLTextAreaElement,Props>(({label,error,hint,className,id,...props},ref)=>{
  const generatedId=useId();
  const areaId=id??generatedId;
  const describedBy=error?`${areaId}-error`:hint?`${areaId}-hint`:undefined;
  return(
  <div className="flex flex-col gap-1.5">
    {label&&<label htmlFor={areaId} className="text-sm font-medium text-text-primary">{label}</label>}
    <textarea ref={ref} id={areaId} aria-invalid={error?true:undefined} aria-describedby={describedBy} className={cn('w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm text-text-primary bg-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all resize-none',error?'border-danger':'border-border',className)} {...props}/>
    {error?<p id={`${areaId}-error`} role="alert" className="text-xs text-danger-text">{error}</p>:hint?<p id={`${areaId}-hint`} className="text-xs text-text-secondary">{hint}</p>:null}
  </div>
  );
});
Textarea.displayName='Textarea';
