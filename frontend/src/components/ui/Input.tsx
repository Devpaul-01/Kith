import{cn}from'@/utils/cn';import{forwardRef,InputHTMLAttributes,useId}from'react';
interface Props extends InputHTMLAttributes<HTMLInputElement>{label?:string;error?:string;hint?:string;}
export const Input=forwardRef<HTMLInputElement,Props>(({label,error,hint,className,id,...props},ref)=>{
  const generatedId=useId();
  const inputId=id??generatedId;
  const describedBy=error?`${inputId}-error`:hint?`${inputId}-hint`:undefined;
  return(
  <div className="flex flex-col gap-1.5">
    {label&&<label htmlFor={inputId} className="text-sm font-medium text-text-primary">{label}</label>}
    <input ref={ref} id={inputId} aria-invalid={error?true:undefined} aria-describedby={describedBy} className={cn('w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm text-text-primary bg-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all',error?'border-danger focus:ring-danger':'border-border',className)} {...props}/>
    {error?<p id={`${inputId}-error`} role="alert" className="text-xs text-danger-text">{error}</p>:hint?<p id={`${inputId}-hint`} className="text-xs text-text-secondary">{hint}</p>:null}
  </div>
  );
});
Input.displayName='Input';
