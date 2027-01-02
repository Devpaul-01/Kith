import { useEffect, useRef, useState } from 'react';
import { loadIntoMemory, putToSignedUrl, UploadError } from '@/utils/upload';
import { Link, useParams } from 'react-router-dom';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ledgerService } from '@/services/ledger.service';
import { participantService } from '@/services/participant.service';
import { disputeService } from '@/services/dispute.service';
import { invalidateAfterDisputeChange } from '@/utils/invalidateMoney';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { ErrorState } from '@/components/ui/ErrorState';
import { EmptyState } from '@/components/ui/EmptyState';
import { CurrencyAmount } from '@/components/ui/CurrencyAmount';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import showToast from '@/lib/toast';
import { timeAgo } from '@/utils/date';
import {
  AlertTriangle,
  Download,
  Eye,
  GitBranch,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type { LedgerEntry, Participant, Workspace, WorkspaceMember } from '@/types/models';
import { LEDGER_STATUSES } from '@/constants/enums';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ApiError } from '@/types/api';
import { userMessage } from '@/utils/errors';
import { Avatar } from '@/components/ui/Avatar';

// ── Schemas ───────────────────────────────────────────────────────────────────

const createSchema = z.object({
  contributor_id:    z.string().optional(),
  original_amount:   z.coerce.number({ invalid_type_error: 'Enter an amount' }).min(0.01, 'Enter an amount of at least 0.01'),
  note:              z.string().optional(),
  payment_method:    z.string().optional(),
});
type CreateForm = z.infer<typeof createSchema>;

const editSchema = z.object({
  original_amount:   z.coerce.number({ invalid_type_error: 'Enter an amount' }).min(0.01, 'Enter an amount of at least 0.01'),
  note:              z.string().optional(),
  payment_method:    z.string().optional(),
  contributor_id:    z.string().optional(),
});
type EditForm = z.infer<typeof editSchema>;

// What the payment SHOULD have been; the server works out the difference.
// 0 is allowed ("this payment should not count").
const correctionSchema = z.object({
  corrected_amount: z.coerce.number({ invalid_type_error: 'Enter the corrected amount' }).min(0, 'Cannot be negative'),
  note:             z.string().min(10, 'Please explain the correction (at least 10 characters)'),
});
type CorrectionForm = z.infer<typeof correctionSchema>;

const disputeSchema = z.object({
  reason: z.string().trim()
    .min(5, 'Please describe the issue (min 5 characters)')
    .max(1000, 'Please keep it under 1000 characters'),
});
type DisputeForm = z.infer<typeof disputeSchema>;

const rejectSchema = z.object({ reason: z.string().max(300).optional() });
type RejectForm = z.infer<typeof rejectSchema>;

// ── Constant ──────────────────────────────────────────────────────────────────

const PER_PAGE = 20;

// ── Component ─────────────────────────────────────────────────────────────────

export default function ContainerLedgerPage() {
  const { id: containerId } = useParams<{ id: string }>();
  
  // ✅ Get workspace data correctly
  const { workspaceId, workspace, member } = useWorkspace();
  
  // Extract the values you need
  const memberId = member?.id;  // This is the workspace_member_id
  const isAdmin = member?.role === 'admin';
  const baseCurrency = workspace?.base_currency ?? 'USD';
  
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  // ── UI state ──────────────────────────────────────────────────────────────
  const [filterStatus, setFilterStatus] = useState('');
  const [showAdd, setShowAdd]           = useState(false);
  const [showDupe, setShowDupe]         = useState(false);
  const [pendingCreate, setPending]     = useState<CreateForm | null>(null);
  const [editEntry, setEditEntry]       = useState<LedgerEntry | null>(null);
  const [proofEntry, setProofEntry]     = useState<LedgerEntry | null>(null);
  const [corrEntry, setCorrEntry]       = useState<LedgerEntry | null>(null);
  const [disputeEntry, setDisputeEntry] = useState<LedgerEntry | null>(null);
  const [rejectEntry, setRejectEntry]   = useState<LedgerEntry | null>(null);
  const [uploadFile, setUploadFile]     = useState<File | null>(null);
  const [isUploading, setUploading]     = useState(false);

  // ── Forms ─────────────────────────────────────────────────────────────────
  const createForm = useForm<CreateForm>({ resolver: zodResolver(createSchema) });
  // One key per attempt at recording a payment: a double click or a retry after
  // a dropped connection replays the first request instead of recording twice.
  const idemKey = useRef<string | null>(null);
  const newKey = () => { idemKey.current = null; };
  const editForm    = useForm<EditForm>({ resolver: zodResolver(editSchema) });
  const corrForm    = useForm<CorrectionForm>({ resolver: zodResolver(correctionSchema) });
  const disputeForm = useForm<DisputeForm>({ resolver: zodResolver(disputeSchema) });
  const rejectForm  = useForm<RejectForm>({ resolver: zodResolver(rejectSchema) });

  // ── FIX (non-admin): sync contributor_id when memberId becomes available ──
  useEffect(() => {
    if (!isAdmin && memberId) {
      createForm.setValue('contributor_id', memberId);
    }
  }, [memberId, isAdmin]);

  // ── Infinite ledger query ─────────────────────────────────────────────────
  const {
    data,
    isLoading,
    isError,
    error: listError,
    refetch: refetchList,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
  } = useInfiniteQuery({
    queryKey: [...KEYS.ledger(workspaceId, containerId!), { filterStatus }],
    queryFn: ({ pageParam = 1 }) =>
      ledgerService.list(workspaceId, containerId!, {
        page:             pageParam,
        per_page:         PER_PAGE,
        'filter[status]': filterStatus || undefined,
      }),
    getNextPageParam: (lastPage: any) => {
      const p = lastPage?.meta?.pagination;
      if (!p) return undefined;
      const totalPages = Math.ceil((p.total ?? 0) / (p.per_page ?? PER_PAGE));
      return p.page < totalPages ? p.page + 1 : undefined;
    },
    initialPageParam: 1,
  });

  const entries: LedgerEntry[] =
    data?.pages.flatMap((page: any) => page?.entries ?? []) ?? [];

  // The disputes this person raised, so their disputed/resolved rows can link to
  // them. (Admins also have the Disputes list in the sidebar.)
  const hasDisputeRows = entries.some((e) => e.status === 'disputed' || e.status === 'resolved');
  const { data: myDisputes } = useQuery({
    queryKey: [...KEYS.disputes(workspaceId), 'mine'],
    queryFn: () => disputeService.mine(workspaceId, { per_page: 100 }),
    enabled: !!workspaceId && hasDisputeRows,
  });
  const myDisputeByEntry = new Map<string, string>();
  for (const d of myDisputes?.disputes ?? []) {
    if (!myDisputeByEntry.has(d.ledger_entry_id)) myDisputeByEntry.set(d.ledger_entry_id, d.id); // newest first
  }
  const totalCount: number =
    (data?.pages[0] as any)?.meta?.pagination?.total ?? 0;


  
  // ── Participants query (admin only) ───────────────────────────────────────
const { data: participantsData, isLoading: participantsLoading } = useQuery({
  queryKey: [...KEYS.participants(workspaceId, containerId!)],
  queryFn: () => participantService.list(workspaceId, containerId!),
  enabled: isAdmin,
});
const participants: Participant[] = (participantsData as any)?.participants ?? [];
const moneyEnabledParticipants = participants.filter(p => p.money_enabled);

  // ── FIX (admin): sync contributor_id to first valid participant ───────────
  useEffect(() => {
    if (!isAdmin || !showAdd || moneyEnabledParticipants.length === 0) return;
    const currentVal = createForm.getValues('contributor_id');
    const validIds   = moneyEnabledParticipants.map(p => p.workspace_member_id);
    if (!currentVal || !validIds.includes(currentVal)) {
      createForm.setValue('contributor_id', moneyEnabledParticipants[0].workspace_member_id);
    }
  }, [isAdmin, showAdd, moneyEnabledParticipants.length]);

  // ── Cache invalidation ────────────────────────────────────────────────────
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: KEYS.ledger(workspaceId, containerId!) });
    qc.invalidateQueries({ queryKey: KEYS.dashboard(workspaceId) });
  };

  // ── Mutations ─────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: ({ payload, force }: { payload: CreateForm; force?: boolean }) => {
      // Currency and base amount are decided by the server (the workspace currency).
      const requestPayload = {
        entry_type: 'contribution',
        contributor_id: isAdmin ? payload.contributor_id : memberId, // non-admins always pay as themselves
        original_amount: payload.original_amount,
        payment_method: payload.payment_method || null,
        note: payload.note || null,
        is_crypto: false,
      };
      // A deliberate "submit anyway" is a new decision, so it gets its own key.
      if (force || !idemKey.current) idemKey.current = crypto.randomUUID();
      return ledgerService.create(workspaceId, containerId!, requestPayload, force, idemKey.current);
    },
    onSuccess: () => {
      invalidate();
      showToast.success(
        isAdmin ? 'Contribution recorded and confirmed' : 'Submitted. An admin will confirm it.',
      );
      setShowAdd(false);
      newKey();
      createForm.reset();
    },
    onError: (e: unknown) => {
      const err = e as ApiError & { response?: { status?: number } };
      if ((err as any)?.response?.status === 409 || err?.status === 409) {
        setShowDupe(true);
      } else {
        showToast.error(userMessage(e, 'Could not record the contribution. Please try again.'));
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ entryId, payload }: { entryId: string; payload: EditForm }) =>
      ledgerService.update(workspaceId, containerId!, entryId, {
        original_amount:   payload.original_amount,
        note:              payload.note || null,
        payment_method:    payload.payment_method || null,
        ...(isAdmin && payload.contributor_id
          ? { contributor_id: payload.contributor_id }
          : {}),
      }),
    onSuccess: () => { 
      invalidate(); 
      showToast.success('Entry updated'); 
      setEditEntry(null); 
    },
    onError: (e: unknown) => showToast.error(userMessage(e, 'Could not update the entry.')),
  });

  const confirmMutation = useMutation({
    mutationFn: (entryId: string) =>
      ledgerService.confirm(workspaceId, containerId!, entryId),
    onSuccess: () => { 
      invalidate(); 
      showToast.success('Payment confirmed'); 
    },
    onError: (e: unknown) => { showToast.error(userMessage(e, 'Could not confirm the payment.')); invalidate(); },
  });

  const rejectMutation = useMutation({
    mutationFn: ({ entryId, reason }: { entryId: string; reason?: string }) =>
      ledgerService.reject(workspaceId, containerId!, entryId, { reason: reason || undefined }),
    onSuccess: () => {
      invalidate();
      showToast.success('Payment rejected. The member has been told.');
      setRejectEntry(null);
      rejectForm.reset();
    },
    onError: (e: unknown) => { showToast.error(userMessage(e, 'Could not reject the payment.')); invalidate(); },
  });

  const corrMutation = useMutation({
    mutationFn: ({ entryId, payload }: { entryId: string; payload: CorrectionForm }) =>
      ledgerService.addCorrection(workspaceId, containerId!, entryId, payload),
    onSuccess: () => {
      invalidate();
      showToast.success('Correction recorded');
      setCorrEntry(null);
      corrForm.reset();
    },
    onError: (e: unknown) => showToast.error(userMessage(e, 'Could not record the correction.')),
  });

  const deleteMutation = useMutation({
    mutationFn: (entryId: string) =>
      ledgerService.delete(workspaceId, containerId!, entryId),
    onSuccess: () => {
      invalidate();
      showToast.success('Entry deleted');
    },
    onError: (e: unknown) => showToast.error(userMessage(e, 'Could not delete the entry.')),
  });

  const deleteProofMutation = useMutation({
    mutationFn: ({ entryId, proofIndex }: { entryId: string; proofIndex: number }) =>
      ledgerService.deleteProof(workspaceId, containerId!, entryId, proofIndex),
    onSuccess: () => {
      invalidate();
      showToast.success('Proof removed');
    },
    onError: () => showToast.error('Failed to remove proof'),
  });

  const disputeMutation = useMutation({
    mutationFn: ({ entryId, reason }: { entryId: string; reason: string }) =>
      disputeService.raise(workspaceId, containerId!, entryId, { reason }),
    onSuccess: () => {
      invalidateAfterDisputeChange(qc, workspaceId, containerId);
      showToast.success('Dispute raised — admins have been notified');
      setDisputeEntry(null);
      disputeForm.reset();
    },
    onError: (e: unknown) => showToast.error(userMessage(e, 'Could not raise the dispute.')),
  });

  // ── Proof upload: signed URL → PUT to storage → confirm ──────────────────
  const handleProofUpload = async () => {
    if (!proofEntry || !uploadFile) return;
    setUploading(true);
    try {
      const { upload_url, file_path } = await ledgerService.getUploadProofUrl(
        workspaceId, containerId!, proofEntry.id,
        { filename: uploadFile.name, content_type: uploadFile.type, file_size: uploadFile.size },
      );
      await putToSignedUrl(upload_url, uploadFile);
      await ledgerService.confirmProof(workspaceId, containerId!, proofEntry.id, {
        file_path, 
        name: uploadFile.name, 
        size: uploadFile.size, 
        mime_type: uploadFile.type,
      });
      invalidate();
      showToast.success('Proof uploaded');
      setProofEntry(null);
      setUploadFile(null);
    } catch (err) {
      showToast.error(err instanceof UploadError ? err.message : 'Failed to upload proof');
    } finally {
      setUploading(false);
    }
  };

  // ── View proof ────────────────────────────────────────────────────────────
  const handleViewProof = async (entry: LedgerEntry, fileIndex = 0) => {
    try {
      const { url } = await ledgerService.getProofUrl(
        workspaceId, containerId!, entry.id, fileIndex,
      );
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      showToast.error('Could not load proof');
    }
  };

  // ── Export CSV ────────────────────────────────────────────────────────────
  const handleExport = async () => {
    try {
      const csv = await ledgerService.export(workspaceId, { container_id: containerId });
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      Object.assign(document.createElement('a'), {
        href: url, 
        download: `ledger-${containerId}-${Date.now()}.csv`,
      }).click();
      URL.revokeObjectURL(url);
    } catch {
      showToast.error('Export failed');
    }
  };

  // ── Open edit modal pre-filled ────────────────────────────────────────────
  const openEdit = (entry: LedgerEntry) => {
    editForm.reset({
      original_amount:   entry.original_amount,
      note:              entry.note ?? '',
      payment_method:    entry.payment_method ?? '',
      contributor_id:    entry.contributor_id,
    });
    setEditEntry(entry);
  };

  // ── Per-entry capability flags ────────────────────────────────────────────
  const canEdit = (e: LedgerEntry) =>
    e.status === 'pending' && (isAdmin || e.contributor_id === memberId);

  const canUploadProof = (e: LedgerEntry) =>
    (e.status === 'pending' || e.status === 'proof_uploaded') &&
    (isAdmin || e.contributor_id === memberId);

  const canConfirm = (e: LedgerEntry) =>
    isAdmin && (e.status === 'pending' || e.status === 'proof_uploaded');

  const canReject = (e: LedgerEntry) =>
    isAdmin && (e.status === 'pending' || e.status === 'proof_uploaded');

  // Only a confirmed payment/expense can be corrected (the server enforces the same).
  const canCorrect = (e: LedgerEntry) =>
    isAdmin && e.status === 'confirmed' && ['contribution', 'expense', 'carry_forward'].includes((e as any).entry_type ?? 'contribution');

  const canDispute = (e: LedgerEntry) =>
    e.status === 'confirmed' && (isAdmin || e.contributor_id === memberId);

  // Mirrors backend ledger.service.js deleteEntry: pending/proof_uploaded only, owner or admin
  const canDelete = (e: LedgerEntry) =>
    ['pending', 'proof_uploaded'].includes(e.status) && (isAdmin || e.contributor_id === memberId);

  // Mirrors backend ledger.service.js deleteProof: the owner only while the entry
  // is pending; once it is confirmed, disputed or resolved, admins only.
  const canDeleteProof = (e: LedgerEntry) =>
    isAdmin || (e.contributor_id === memberId && ['pending', 'proof_uploaded'].includes(e.status));
    return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-5">

      {/* ── Toolbar ── */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold text-text-primary">Ledger</h2>
          {totalCount > 0 && (
            <span className="text-xs text-text-secondary">({totalCount} total)</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <select
            aria-label="Filter by status"
            className="text-xs border border-border rounded-lg px-2 py-1.5 bg-white focus:outline-none max-w-[130px]"
            value={filterStatus}
            onChange={e => setFilterStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {LEDGER_STATUSES.map(s => (
              <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
            ))}
          </select>

          {isAdmin && (
            <button
              title="Export CSV"
              aria-label="Export CSV"
              onClick={handleExport}
              className="p-1.5 rounded-lg border border-border text-text-secondary hover:text-primary hover:border-primary transition-colors"
            >
              <Download size={14} />
            </button>
          )}

          <Button size="sm" onClick={() => setShowAdd(true)}>
            <Plus size={14} /> Add
          </Button>
        </div>
      </div>

      {/* ── Loading ── */}
      {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}

      {/* ── Error / not found ── */}
      {isError && (
        [400, 403, 404, 422].includes((listError as { response?: { status?: number } })?.response?.status ?? 0) ? (
          <EmptyState
            icon={<Receipt size={36} />}
            title="We couldn't find this pool"
            description="The link may be wrong, or you may not have access to it. Go back to your pools and pick one from the list."
          />
        ) : (
          <ErrorState message={userMessage(listError, 'Could not load the ledger. Check your connection and try again.')} onRetry={() => refetchList()} />
        )
      )}

      {/* ── Empty ── */}
      {!isLoading && !isError && entries.length === 0 && (
        <EmptyState
          icon={<Receipt size={36} />}
          title="No contributions yet"
          description={
            filterStatus
              ? `No entries with status "${filterStatus.replace(/_/g, ' ')}"`
              : 'Record the first contribution to get started.'
          }
        />
      )}

      {/* ── Entry list ── */}
      <div className="space-y-3">
        {entries.map(entry => {
          const hasProofs = (entry.proofs?.length ?? 0) > 0;

          return (
            <div
              key={entry.id}
              className="bg-white border border-border rounded-xl p-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
            >
              {/* Left */}
              <div className="flex-1 min-w-0">
                <p className="flex items-center gap-2 font-medium text-text-primary text-sm min-w-0">
                  {entry.contributor_name && <Avatar src={entry.contributor_avatar_url} name={entry.contributor_name} size="xs" decorative />}
                  <span className="truncate">{entry.contributor_name ?? '—'}</span>
                </p>
                <p className="text-xs text-text-secondary mt-0.5">
                  <CurrencyAmount amount={entry.original_amount} currency={entry.original_currency} />
                  {' · '}
                  {timeAgo(entry.recorded_at ?? entry.created_at)}
                  {entry.recorded_by_name && entry.recorded_by_name !== entry.contributor_name && (
                    <> · by <Avatar src={entry.recorded_by_avatar_url} name={entry.recorded_by_name} size="xs" decorative className="align-middle mr-1" />{entry.recorded_by_name}</>
                  )}
                </p>
                {entry.note && (
                  <p className="text-xs text-text-secondary mt-1 italic truncate">{entry.note}</p>
                )}
                {entry.confirmed_by_name && (
                  <p className="text-xs text-emerald-600 mt-0.5">
                    ✓ confirmed by <Avatar src={entry.confirmed_by_avatar_url} name={entry.confirmed_by_name} size="xs" decorative className="align-middle mr-1" />{entry.confirmed_by_name}
                  </p>
                )}
              </div>

              {/* Right: badge + actions */}
              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap sm:flex-shrink-0">
                <Badge status={entry.status} />

                {canConfirm(entry) && (
                  <button
                    onClick={() => confirmMutation.mutate(entry.id)}
                    disabled={confirmMutation.isPending}
                    className="text-xs text-primary font-semibold hover:underline disabled:opacity-50 whitespace-nowrap"
                  >
                    Confirm
                  </button>
                )}

                {canReject(entry) && (
                  <button
                    title="Reject payment"
                    aria-label="Reject payment"
                    onClick={() => { rejectForm.reset(); setRejectEntry(entry); }}
                    className="text-text-secondary hover:text-danger transition-colors"
                  >
                    <XCircle size={14} />
                  </button>
                )}

                {canEdit(entry) && (
                  <button 
                    title="Edit entry"
                    aria-label="Edit entry" 
                    onClick={() => openEdit(entry)}
                    className="text-text-secondary hover:text-primary transition-colors"
                  >
                    <Pencil size={14} />
                  </button>
                )}

                {canUploadProof(entry) && (
                  <button 
                    title="Upload proof"
                    aria-label="Upload proof"
                    onClick={() => { setProofEntry(entry); setUploadFile(null); }}
                    className="text-text-secondary hover:text-primary transition-colors"
                  >
                    <Upload size={14} />
                  </button>
                )}

                {hasProofs && (isAdmin || entry.contributor_id === memberId) && (
                  <button
                    title={`View proof${entry.proofs!.length > 1 ? ` (${entry.proofs!.length})` : ''}`}
                    aria-label="View proof"
                    onClick={() => handleViewProof(entry)}
                    className="text-text-secondary hover:text-primary transition-colors"
                  >
                    <Eye size={14} />
                  </button>
                )}

                {hasProofs && canDeleteProof(entry) && (
                  <button
                    title="Remove proof"
                    aria-label="Remove proof"
                    onClick={() => {
                      if (confirm('Remove this proof file?')) {
                        deleteProofMutation.mutate({ entryId: entry.id, proofIndex: entry.proofs!.length - 1 });
                      }
                    }}
                    disabled={deleteProofMutation.isPending}
                    className="text-text-secondary hover:text-danger transition-colors disabled:opacity-50"
                  >
                    <X size={14} />
                  </button>
                )}

                {myDisputeByEntry.has(entry.id) && (
                  <Link
                    to={`/app/disputes/${myDisputeByEntry.get(entry.id)}`}
                    className="text-xs text-primary font-semibold hover:underline whitespace-nowrap"
                  >
                    View dispute
                  </Link>
                )}

                {canDispute(entry) && (
                  <button
                    title="Raise dispute"
                    aria-label="Raise dispute"
                    onClick={() => { disputeForm.reset(); setDisputeEntry(entry); }}
                    className="text-text-secondary hover:text-amber-500 transition-colors"
                  >
                    <AlertTriangle size={14} />
                  </button>
                )}

                {canCorrect(entry) && (
                  <button 
                    title="Correct the amount"
                    aria-label="Correct the amount"
                    onClick={() => { corrForm.reset({ corrected_amount: entry.original_amount }); setCorrEntry(entry); }}
                    className="text-text-secondary hover:text-primary transition-colors"
                  >
                    <GitBranch size={14} />
                  </button>
                )}

                {canDelete(entry) && (
                  <button
                    title="Delete entry"
                    aria-label="Delete entry"
                    onClick={() => {
                      if (confirm('Delete this entry? This cannot be undone.')) {
                        deleteMutation.mutate(entry.id);
                      }
                    }}
                    disabled={deleteMutation.isPending}
                    className="text-text-secondary hover:text-danger transition-colors disabled:opacity-50"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Load more ── */}
      {(hasNextPage || isFetchingNextPage) && (
        <div className="flex justify-center pt-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fetchNextPage()}
            loading={isFetchingNextPage}
            disabled={isFetchingNextPage}
          >
            {isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
        {/* ═══════════════════════ MODALS ════════════════════════════════════ */}

      {/* ── Add Contribution ── */}
      <Modal
        open={showAdd}
        onClose={() => { setShowAdd(false); newKey(); createForm.reset(); }}
        title="Record Contribution"
        description={`All amounts in this workspace are in ${baseCurrency}.`}
      >
        <form
          onSubmit={createForm.handleSubmit(p => { setPending(p); createMutation.mutate({ payload: p }); })}
          className="space-y-4"
        >
          {isAdmin && (
  <div className="flex flex-col gap-1">
    <label className="text-xs font-medium text-text-secondary">Recording for</label>
    {participantsLoading ? (
      <div className="flex items-center justify-center py-2">
        <Spinner size="sm" />
      </div>
    ) : moneyEnabledParticipants.length === 0 ? (
      <div className="text-sm text-text-secondary bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
        ⚠️ No participants with money tracking enabled. 
        <Link to={`/app/containers/${containerId}/participants`} className="text-primary underline ml-1">
          Add participants first
        </Link>
      </div>
    ) : (
      <select
        aria-label="Recording for"
        className="text-sm border border-border rounded-xl px-3 py-2 focus:outline-none bg-white w-full"
        {...createForm.register('contributor_id')}
      >
        {moneyEnabledParticipants.map(p => (
          <option key={p.workspace_member_id} value={p.workspace_member_id}>
            {p.display_name}
          </option>
        ))}
      </select>
    )}
  </div>
)}

          <Input 
            label={`Amount (${baseCurrency})`} 
            type="number" 
            inputMode="decimal"
            step="0.01" 
            placeholder="10000"
            error={createForm.formState.errors.original_amount?.message}
            {...createForm.register('original_amount')} 
          />
          <div className="flex flex-col gap-1">
  <label className="text-xs font-medium text-text-secondary">
    Payment method (optional)
  </label>
  <select
    aria-label="Payment method"
    className="text-sm border border-border rounded-xl px-3 py-2 focus:outline-none bg-white w-full"
    {...createForm.register('payment_method')}
  >
    <option value="">Select payment method</option>
    <option value="cash">Cash</option>
    <option value="bank_transfer">Bank Transfer</option>
    <option value="mobile_money">Mobile Money</option>
    <option value="crypto">Crypto</option>
    <option value="other">Other</option>
  </select>
</div>
          <Textarea 
            label="Notes (optional)" 
            placeholder="Payment for…" 
            rows={2}
            {...createForm.register('note')} 
          />

          <div className="flex gap-3 pt-2">
            <Button 
              variant="secondary" 
              fullWidth 
              type="button"
              onClick={() => { setShowAdd(false); newKey(); createForm.reset(); }}
            >
              Cancel
            </Button>
            <Button fullWidth type="submit" loading={createMutation.isPending}>Submit</Button>
          </div>
        </form>
      </Modal>

      {/* ── Duplicate warning ── */}
      <Modal 
        open={showDupe} 
        onClose={() => setShowDupe(false)} 
        title="Possible Duplicate"
        description="A similar contribution was recorded within the last 10 minutes. Submit anyway?"
      >
        <div className="flex gap-3 pt-2">
          <Button variant="secondary" fullWidth onClick={() => setShowDupe(false)}>Cancel</Button>
          <Button 
            variant="danger" 
            fullWidth
            onClick={() => { 
              if (pendingCreate) { 
                createMutation.mutate({ payload: pendingCreate, force: true }); 
                setShowDupe(false); 
              } 
            }}
          >
            Submit anyway
          </Button>
        </div>
      </Modal>

      {/* ── Edit entry ── */}
      <Modal open={!!editEntry} onClose={() => setEditEntry(null)} title="Edit Entry">
        <form
          onSubmit={editForm.handleSubmit(p => editEntry && updateMutation.mutate({ entryId: editEntry.id, payload: p }))}
          className="space-y-4"
        >
          {isAdmin && moneyEnabledParticipants.length > 0 && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-secondary">Contributor</label>
              <select 
                aria-label="Contributor"
                className="text-sm border border-border rounded-xl px-3 py-2 focus:outline-none bg-white w-full"
                {...editForm.register('contributor_id')}
              >
                {moneyEnabledParticipants.map(p => (
                  <option key={p.workspace_member_id} value={p.workspace_member_id}>
                    {p.display_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <Input 
            label={`Amount (${baseCurrency})`} 
            type="number" 
            inputMode="decimal"
            step="0.01"
            error={editForm.formState.errors.original_amount?.message}
            {...editForm.register('original_amount')} 
          />
          <div className="flex flex-col gap-1">
  <label className="text-xs font-medium text-text-secondary">
    Payment method (optional)
  </label>
  <select
    aria-label="Payment method"
    className="text-sm border border-border rounded-xl px-3 py-2 focus:outline-none bg-white w-full"
    {...editForm.register('payment_method')}
  >
    <option value="">Select payment method</option>
    <option value="cash">Cash</option>
    <option value="bank_transfer">Bank Transfer</option>
    <option value="mobile_money">Mobile Money</option>
    <option value="crypto">Crypto</option>
    <option value="other">Other</option>
  </select>
</div>
          <Textarea 
            label="Notes (optional)" 
            rows={2} 
            {...editForm.register('note')} 
          />

          <div className="flex gap-3 pt-2">
            <Button variant="secondary" fullWidth type="button" onClick={() => setEditEntry(null)}>Cancel</Button>
            <Button fullWidth type="submit" loading={updateMutation.isPending}>Save changes</Button>
          </div>
        </form>
      </Modal>

      {/* ── Upload proof ── */}
      <Modal
        open={!!proofEntry}
        onClose={() => { setProofEntry(null); setUploadFile(null); }}
        title="Upload Proof"
        description="Accepted formats: images (JPEG, PNG, WEBP) and PDF."
      >
        <div className="space-y-4">
          <input 
            ref={fileRef} 
            type="file" 
            accept="image/*,application/pdf" 
            className="hidden"
            onChange={async e => {
              const picked = e.target.files?.[0];
              if (!picked) return setUploadFile(null);
              try { setUploadFile(await loadIntoMemory(picked)); }
              catch (err) { showToast.error((err as Error).message); }
            }} 
          />

          {uploadFile ? (
            <div className="text-sm text-text-secondary border border-border rounded-lg px-3 py-2 flex items-center justify-between">
              <span className="truncate">{uploadFile.name}</span>
              <button 
                onClick={() => setUploadFile(null)} 
                className="text-xs text-destructive ml-2 shrink-0"
              >
                Remove
              </button>
            </div>
          ) : (
            <Button variant="secondary" fullWidth onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Choose file
            </Button>
          )}

          <div className="flex gap-3 pt-2">
            <Button 
              variant="secondary" 
              fullWidth 
              onClick={() => { setProofEntry(null); setUploadFile(null); }}
            >
              Cancel
            </Button>
            <Button 
              fullWidth 
              onClick={handleProofUpload} 
              loading={isUploading} 
              disabled={!uploadFile}
            >
              Upload
            </Button>
          </div>
        </div>
      </Modal>

      {/* ── Raise Dispute ── */}
      <Modal
        open={!!disputeEntry}
        onClose={() => { setDisputeEntry(null); disputeForm.reset(); }}
        title="Raise a Dispute"
        description={
          disputeEntry
            ? `Disputing contribution of ${disputeEntry.original_amount} ${disputeEntry.original_currency}. Admins will be notified to review.`
            : undefined
        }
      >
        <form
          onSubmit={disputeForm.handleSubmit(p =>
            disputeEntry && disputeMutation.mutate({ entryId: disputeEntry.id, reason: p.reason }),
          )}
          className="space-y-4"
        >
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            <AlertTriangle size={14} className="text-amber-500 mt-0.5 shrink-0" />
            <p className="text-xs text-amber-700">
              Use this only if you believe the amount or status is incorrect.
              Disputes are visible to all workspace admins.
            </p>
          </div>

          <Textarea
            label="Reason for dispute"
            placeholder="Explain what is incorrect and what the correct value should be…"
            rows={3}
            error={disputeForm.formState.errors.reason?.message}
            {...disputeForm.register('reason')}
          />

          <div className="flex gap-3 pt-2">
            <Button 
              variant="secondary" 
              fullWidth 
              type="button"
              onClick={() => { setDisputeEntry(null); disputeForm.reset(); }}
            >
              Cancel
            </Button>
            <Button 
              variant="danger" 
              fullWidth 
              type="submit" 
              loading={disputeMutation.isPending}
            >
              Submit dispute
            </Button>
          </div>
        </form>
      </Modal>

      {/* ── Correct an amount (admin only) ── */}
      <Modal
        open={!!corrEntry}
        onClose={() => { setCorrEntry(null); corrForm.reset(); }}
        title="Correct the amount"
        description={
          corrEntry
            ? `${corrEntry.contributor_name ?? 'This member'} is recorded as having paid ${corrEntry.original_amount} ${baseCurrency}.`
            : undefined
        }
      >
        <form
          onSubmit={corrForm.handleSubmit(p => corrEntry && corrMutation.mutate({ entryId: corrEntry.id, payload: p }))}
          className="space-y-4"
        >
          <p className="text-xs text-text-secondary bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            Enter what the amount <strong>should have been</strong>. Kith records the difference as a
            separate, confirmed correction linked to the original, so nothing is erased and the history
            stays visible. Enter 0 if this payment should not count at all.
          </p>

          <Input 
            label={`Correct amount (${baseCurrency})`} 
            type="number" 
            inputMode="decimal"
            step="0.01" 
            error={corrForm.formState.errors.corrected_amount?.message}
            {...corrForm.register('corrected_amount')} 
          />
          <Textarea 
            label="Reason (required)" 
            rows={2} 
            placeholder="For example: typed 50,000 but the transfer was 5,000"
            error={corrForm.formState.errors.note?.message}
            {...corrForm.register('note')} 
          />

          <div className="flex gap-3 pt-2">
            <Button 
              variant="secondary" 
              fullWidth 
              type="button"
              onClick={() => { setCorrEntry(null); corrForm.reset(); }}
            >
              Cancel
            </Button>
            <Button fullWidth type="submit" loading={corrMutation.isPending}>Record correction</Button>
          </div>
        </form>
      </Modal>

      {/* ── Reject a pending payment (admin only) ── */}
      <Modal
        open={!!rejectEntry}
        onClose={() => { setRejectEntry(null); rejectForm.reset(); }}
        title="Reject this payment?"
        description={
          rejectEntry
            ? `${rejectEntry.contributor_name ?? 'The member'} recorded ${rejectEntry.original_amount} ${baseCurrency}. It will not count towards the total, and they will be told.`
            : undefined
        }
      >
        <form
          onSubmit={rejectForm.handleSubmit(p => rejectEntry && rejectMutation.mutate({ entryId: rejectEntry.id, reason: p.reason }))}
          className="space-y-4"
        >
          <Textarea
            label="Reason (optional, shown to the member)"
            rows={2}
            placeholder="For example: no transfer received yet"
            {...rejectForm.register('reason')}
          />
          <div className="flex gap-3 pt-2">
            <Button variant="secondary" fullWidth type="button" onClick={() => { setRejectEntry(null); rejectForm.reset(); }}>Cancel</Button>
            <Button variant="danger" fullWidth type="submit" loading={rejectMutation.isPending}>Reject payment</Button>
          </div>
        </form>
      </Modal>

    </div>
  );
}

