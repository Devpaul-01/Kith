import{useQuery,useMutation,useQueryClient,useInfiniteQuery}from'@tanstack/react-query';
import{notificationService}from'@/services/notification.service';
import{KEYS}from'@/constants/queryKeys';
import{useWorkspace}from'./useWorkspace';
import showToast from'@/lib/toast';

// Every notification query is keyed by the active workspace and only runs when there is one.
// The key (not an effect) is what keeps workspaces apart: switching workspace selects a different
// cache entry, so the previous workspace's list/unread count can never be rendered, not even for
// one frame, and a slow response for workspace A lands in A's entry instead of overwriting B's.
// There is deliberately no placeholderData/keepPreviousData here.

export function useNotificationCount(){
  const{workspaceId}=useWorkspace();
  return useQuery({
    queryKey:KEYS.notificationCount(workspaceId),
    queryFn:()=>notificationService.getCount(workspaceId),
    enabled:!!workspaceId,
    refetchInterval:30_000,
    staleTime:0,
  });
}

export function useNotifications(){
  const{workspaceId}=useWorkspace();
  return useInfiniteQuery({
    queryKey:KEYS.notifications(workspaceId),
    queryFn:({pageParam=1})=>notificationService.list({page:pageParam as number,per_page:20,workspace_id:workspaceId}),
    enabled:!!workspaceId,
    initialPageParam:1,
    getNextPageParam:(last:Record<string,unknown>)=>{
      const meta=last?.meta as{pagination?:{page:number;total_pages:number}}|undefined;
      if(meta?.pagination&&meta.pagination.page<meta.pagination.total_pages)return meta.pagination.page+1;
      return undefined;
    },
  });
}

export function useMarkRead(){
  const qc=useQueryClient();
  const{workspaceId}=useWorkspace();
  return useMutation({
    // The workspace is sent so the server can narrow authorisation to it; the server still verifies
    // that the notification belongs to the caller and never trusts this value on its own.
    mutationFn:(id:string)=>notificationService.markRead(id,workspaceId||undefined),
    // Lives here, not in a mutate() callback: those are dropped when the calling item unmounts
    // (the drawer closes on tap), which would make a failure silent again.
    onError:()=>showToast.error("Couldn't mark this notification as read. Please try again."),
    // React Query runs the LATEST render's callbacks for an in-flight mutation, so the workspace
    // has to be captured when the mutation starts, not read from the closure when it ends.
    onMutate:()=>({workspaceId}),
    onSuccess:(_data,_id,ctx)=>{
      qc.invalidateQueries({queryKey:KEYS.notifications(ctx.workspaceId)});
      qc.invalidateQueries({queryKey:KEYS.notificationCount(ctx.workspaceId)});
    },
  });
}

export function useMarkAllRead(){
  const qc=useQueryClient();
  const{workspaceId}=useWorkspace();
  return useMutation({
    mutationFn:()=>notificationService.markAllRead(workspaceId||undefined),
    onMutate:()=>({workspaceId}),
    onSuccess:(_data,_vars,ctx)=>{
      qc.invalidateQueries({queryKey:KEYS.notifications(ctx.workspaceId)});
      qc.invalidateQueries({queryKey:KEYS.notificationCount(ctx.workspaceId)});
    },
  });
}
