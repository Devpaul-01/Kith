import{cn}from'@/utils/cn';import{forwardRef,useId,SelectHTMLAttributes}from'react';import{ChevronDown}from'lucide-react';
interface Option{value:string;label:string;}
interface Props extends SelectHTMLAttributes<HTMLSelectElement>{label?:string;error?:string;hint?:string;options:Option[];placeholder?:string;}
export const Select=forwardRef<HTMLSelectElement,Props>(({label,error,hint,options,placeholder,className,id,...props},ref)=>{
  const autoId=useId();
  const selectId=id??autoId;
  const describedBy=error?`${selectId}-error`:hint?`${selectId}-hint`:undefined;
  return(
  <div className="flex flex-col gap-1.5">
    {label&&<label htmlFor={selectId} className="text-sm font-medium text-text-primary">{label}</label>}
    <div className="relative">
      <select id={selectId} ref={ref} aria-invalid={error?true:undefined} aria-describedby={describedBy} className={cn('w-full appearance-none rounded-xl border px-3.5 py-2.5 text-base sm:text-sm text-text-primary bg-white focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all pr-9',error?'border-danger':'border-border',className)} {...props}>
        {placeholder&&<option value="">{placeholder}</option>}
        {options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary"/>
    </div>
    {error?<p id={`${selectId}-error`} role="alert" className="text-xs text-danger-text">{error}</p>:hint?<p id={`${selectId}-hint`} className="text-xs text-text-secondary">{hint}</p>:null}
  </div>
);});
Select.displayName='Select';
