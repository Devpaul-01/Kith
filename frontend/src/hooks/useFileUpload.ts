import{useState}from'react';import showToast from'@/lib/toast';import{userMessage}from'@/utils/errors';import{loadIntoMemory,putToSignedUrl,UploadError}from'@/utils/upload';import type{FileInfo}from'@/types/models';
interface UploadResult{upload_url:string;file_path:string;}
// Server sentences are written for people; "Request failed with status code 400" and "Failed to fetch" are not.
function uploadErrorMessage(e:unknown):string{
  const err=e as{isAxiosError?:boolean;name?:string;message?:string};
  if(e instanceof UploadError)return e.message;
  if(err?.isAxiosError)return userMessage(e,'Could not save the file. Please try again.');
  if(err?.name==='TypeError')return'Upload failed. Check your connection and try again.';
  return err?.message||'Upload failed. Please try again.';
}
export function useFileUpload(){
  const[uploading,setUploading]=useState(false);
  const[progress,setProgress]=useState(0);
  async function uploadFile(getUrlFn:(f:FileInfo)=>Promise<UploadResult>,confirmFn:(filePath:string,filename:string)=>Promise<unknown>|void,file:File):Promise<{file_path:string}|null>{
    setUploading(true);setProgress(0);
    try{
      const copy=await loadIntoMemory(file);
      const{upload_url,file_path}=await getUrlFn({filename:file.name,content_type:file.type,file_size:file.size});
      setProgress(33);
      await putToSignedUrl(upload_url,copy);
      setProgress(66);
      await confirmFn(file_path,file.name);
      setProgress(100);
      return{file_path};
    }catch(e:unknown){showToast.error(uploadErrorMessage(e));return null;}
    finally{setUploading(false);}
  }
  return{uploadFile,uploading,progress};
}
