import{cn}from'@/utils/cn';import{Spinner}from'./Spinner';import type{ButtonHTMLAttributes}from'react';
interface Props extends ButtonHTMLAttributes<HTMLButtonElement>{variant?:'primary'|'secondary'|'danger'|'ghost';size?:'sm'|'md'|'lg';loading?:boolean;fullWidth?:boolean;}
export function Button({variant='primary',size='md',loading,fullWidth,children,className,disabled,...props}:Props){
  const base='inline-flex items-center justify-center gap-2 font-semibold rounded-xl transition duration-150 active:scale-[0.98] motion-reduce:transform-none disabled:active:scale-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed';
  const variants={primary:'bg-primary text-white hover:bg-primary-hover focus-visible:ring-primary shadow-sm',secondary:'bg-white text-text-primary border border-border hover:bg-slate-50 focus-visible:ring-primary',danger:'bg-red-600 text-white hover:bg-red-700 focus-visible:ring-danger',ghost:'text-text-secondary hover:bg-slate-100 focus-visible:ring-slate-400'};
  const sizes={sm:'px-3 py-1.5 text-sm min-h-9 [@media(pointer:coarse)]:min-h-11',md:'px-4 py-2.5 text-sm min-h-10 [@media(pointer:coarse)]:min-h-11',lg:'px-6 py-3 text-base'};
  return<button className={cn(base,variants[variant],sizes[size],fullWidth&&'w-full',className)} disabled={disabled||loading} aria-busy={loading||undefined} {...props}>{loading&&<Spinner size="sm"/>}{children}</button>;
}
