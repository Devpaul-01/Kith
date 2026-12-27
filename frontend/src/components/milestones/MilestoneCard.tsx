// components/milestones/MilestoneCard.tsx
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { milestoneService, type UpdateMilestonePayload } from '@/services/milestone.service';
import { invalidateTimeline } from '@/utils/timelineCache';
import { parseApiError, userMessage } from '@/utils/errors';
import { openSafeUrl, safeHttpUrl } from '@/utils/safeUrl';
import { loadIntoMemory, putToSignedUrl, UploadError } from '@/utils/upload';
import { shrinkImage } from '@/utils/shrinkImage';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { Select } from '@/components/ui/Select';
import showToast from '@/lib/toast';
import { formatDate } from '@/utils/date';
import { Pencil, Trash2, Image as ImageIcon, X, Upload } from 'lucide-react';
import type { Milestone } from '@/types/models';

type MilestoneType = NonNullable<Milestone['milestone_type']>;

const MILESTONE_TYPES: Array<{ value: MilestoneType; label: string }> = [
  { value: 'birth', label: '🎂 Birth' },
  { value: 'graduation', label: '🎓 Graduation' },
  { value: 'wedding', label: '💍 Wedding' },
  { value: 'death', label: '🕊️ Memorial' },
  { value: 'migration', label: '✈️ Migration' },
  { value: 'achievement', label: '🏆 Achievement' },
  { value: 'custom', label: '📌 Custom' },
];

interface MilestoneCardProps {
  milestone: Milestone;
  workspaceId: string;
  isAdmin: boolean;
  onDelete?: () => void;
  onUpdate?: () => void;
}

export function MilestoneCard({ milestone, workspaceId, isAdmin, onDelete, onUpdate }: MilestoneCardProps) {
  const qc = useQueryClient();
  const [showEditModal, setShowEditModal] = useState(false);
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  // The form is filled from the current milestone every time the dialog opens, and
  // `original` remembers those values so that only fields the person changed are sent.
  const snapshot = () => ({
    title: milestone.title,
    milestone_date: milestone.milestone_date,
    description: milestone.description || '',
    milestone_type: milestone.milestone_type,
  });
  const [editForm, setEditForm] = useState(snapshot);
  const [original, setOriginal] = useState(snapshot);
  const [titleError, setTitleError] = useState<string>();

  const openEdit = () => {
    setEditForm(snapshot());
    setOriginal(snapshot());
    setTitleError(undefined);
    setShowEditModal(true);
  };

  const closePhotoModal = () => {
    setShowPhotoModal(false);
    setSelectedFile(null);
  };

  // A 404 means someone else deleted it: close the dialogs and refetch so the card goes.
  const handleError = (error: unknown, fallback: string) => {
    if (parseApiError(error).status === 404) {
      setShowEditModal(false);
      closePhotoModal();
      showToast.error('This milestone no longer exists.');
      invalidateTimeline(qc, workspaceId);
      return;
    }
    showToast.error(error instanceof UploadError ? error.message : userMessage(error, fallback));
  };

  const updateMutation = useMutation({
    mutationFn: (changes: UpdateMilestonePayload) => milestoneService.update(workspaceId, milestone.id, changes),
    onSuccess: () => {
      invalidateTimeline(qc, workspaceId);
      showToast.success('Milestone updated');
      setShowEditModal(false);
      onUpdate?.();
    },
    onError: (error) => handleError(error, 'Failed to update milestone'),
  });

  const handleSave = () => {
    const title = editForm.title.trim();
    if (!title) {
      setTitleError('Title is required');
      return;
    }
    const next = { ...editForm, title };
    const changes = Object.fromEntries(
      (Object.keys(next) as Array<keyof typeof next>)
        .filter((key) => next[key] !== original[key])
        .map((key) => [key, next[key]]),
    ) as UpdateMilestonePayload;

    if (!Object.keys(changes).length) {
      setShowEditModal(false);
      return;
    }
    updateMutation.mutate(changes);
  };

  const deleteMutation = useMutation({
    mutationFn: () => milestoneService.delete(workspaceId, milestone.id),
    onSuccess: () => {
      invalidateTimeline(qc, workspaceId);
      showToast.success('Milestone deleted');
      onDelete?.();
    },
    onError: (error) => handleError(error, 'Failed to delete'),
  });

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!selectedFile?.type.startsWith('image/')) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const uploadPhotoMutation = useMutation({
    mutationFn: async () => {
      if (!selectedFile) throw new Error('No file selected');
      const photo = await shrinkImage(selectedFile);

      const { upload_url, file_path } = await milestoneService.getPhotoUploadUrl(
        workspaceId,
        milestone.id,
        {
          filename: photo.name,
          content_type: photo.type,
          file_size: photo.size,
        }
      );

      await putToSignedUrl(upload_url, photo);

      await milestoneService.confirmPhoto(workspaceId, milestone.id, {
        file_path,
        name: photo.name,
        size: photo.size,
        mime_type: photo.type,
      });
    },
    onSuccess: () => {
      invalidateTimeline(qc, workspaceId);
      showToast.success('Photo uploaded');
      closePhotoModal();
    },
    onError: (error) => handleError(error, 'Failed to upload photo'),
    onSettled: () => setIsUploading(false),
  });

  const handlePhotoUpload = () => {
    if (!selectedFile) {
      showToast.error('Please select a file');
      return;
    }
    setIsUploading(true);
    uploadPhotoMutation.mutate();
  };

  const photos = milestone.photos || [];
  const milestoneType = MILESTONE_TYPES.find(t => t.value === milestone.milestone_type)?.label;

  return (
    <>
      <div className="relative pl-12">
        <div className="absolute left-3.5 top-2 w-3 h-3 rounded-full bg-primary border-2 border-white ring-2 ring-primary-light" />
        <div className="bg-white border border-border rounded-xl p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-semibold text-text-primary">{milestone.title}</p>
                {milestoneType && (
                  <span className="text-xs bg-surface-alt px-2 py-0.5 rounded-full text-text-secondary">
                    {milestoneType}
                  </span>
                )}
              </div>
              <p className="text-xs text-primary font-medium mt-0.5">
                📅 {formatDate(milestone.milestone_date)}
              </p>
              {milestone.description && (
                <p className="text-sm text-text-secondary mt-2">{milestone.description}</p>
              )}
              
              {/* Photos */}
              {photos.length > 0 && (
                <div className="flex gap-2 mt-3 flex-wrap">
                  {photos.map((photo, idx) => {
                    const url = safeHttpUrl(photo.url);
                    if (!url) {
                      return (
                        <div
                          key={idx}
                          role="img"
                          aria-label={`${photo.name}: photo unavailable`}
                          title="Photo unavailable"
                          className="w-16 h-16 rounded-lg border border-border flex items-center justify-center bg-surface-alt opacity-60"
                        >
                          <ImageIcon size={20} className="text-text-secondary" />
                        </div>
                      );
                    }
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => openSafeUrl(url)}
                        aria-label={`Open ${photo.name}`}
                        className="w-16 h-16 rounded-lg overflow-hidden border border-border hover:border-primary transition-colors"
                      >
                        {photo.mime_type.startsWith('image/') ? (
                          <img src={url} alt={photo.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-surface-alt">
                            <ImageIcon size={20} className="text-text-secondary" />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            
            {isAdmin && (
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  onClick={() => setShowPhotoModal(true)}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-primary hover:bg-surface-secondary transition-colors"
                  title="Add photo"
                >
                  <ImageIcon size={14} />
                </button>
                <button
                  onClick={openEdit}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-surface-secondary transition-colors"
                  title="Edit milestone"
                >
                  <Pencil size={14} />
                </button>
                <button
                  onClick={() => {
                    if (confirm('Delete this milestone?')) deleteMutation.mutate();
                  }}
                  disabled={deleteMutation.isPending}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-danger hover:bg-surface-secondary transition-colors"
                  title="Delete milestone"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Edit Milestone Modal */}
      <Modal open={showEditModal} onClose={() => setShowEditModal(false)} title="Edit Milestone">
        <div className="space-y-4">
          <Input
            label="Title"
            value={editForm.title}
            error={titleError}
            maxLength={200}
            onChange={(e) => {
              setTitleError(undefined);
              setEditForm({ ...editForm, title: e.target.value });
            }}
          />
          <Input
            label="Date"
            type="date"
            value={editForm.milestone_date}
            onChange={(e) => setEditForm({ ...editForm, milestone_date: e.target.value })}
          />
          <Select
            label="Type"
            options={MILESTONE_TYPES}
            {...(editForm.milestone_type ? {} : { placeholder: 'Keep current type' })}
            value={editForm.milestone_type ?? ''}
            onChange={(e) => setEditForm({ ...editForm, milestone_type: (e.target.value || undefined) as MilestoneType | undefined })}
          />
          <Textarea
            label="Description"
            rows={3}
            value={editForm.description}
            onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
          />
          <div className="flex gap-3">
            <Button variant="secondary" fullWidth onClick={() => setShowEditModal(false)}>
              Cancel
            </Button>
            <Button fullWidth onClick={handleSave} loading={updateMutation.isPending}>
              Save Changes
            </Button>
          </div>
        </div>
      </Modal>

      {/* Upload Photo Modal */}
      <Modal open={showPhotoModal} onClose={closePhotoModal} title="Add Photo to Milestone">
        <div className="space-y-4">
          {selectedFile ? (
            <div className="relative rounded-lg overflow-hidden bg-surface-alt">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Preview"
                  className="w-full h-48 object-cover"
                />
              ) : (
                <div className="w-full h-48 flex items-center justify-center bg-surface-alt">
                  <ImageIcon size={32} className="text-text-secondary" />
                </div>
              )}
              <button
                onClick={() => setSelectedFile(null)}
                aria-label="Remove selected file"
                className="absolute top-2 right-2 bg-black/50 hover:bg-black/70 text-white rounded-full p-1 transition"
              >
                <X size={16} />
              </button>
            </div>
          ) : (
            <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed border-border rounded-lg cursor-pointer hover:border-primary transition-colors">
              <Upload size={24} className="text-text-secondary mb-1" />
              <span className="text-sm text-text-secondary">Click to select image</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const picked = e.target.files?.[0];
                  if (!picked) return;
                  try {
                    setSelectedFile(await loadIntoMemory(picked));
                  } catch (err) {
                    showToast.error((err as Error).message);
                  }
                }}
              />
            </label>
          )}
          <div className="flex gap-3">
            <Button variant="secondary" fullWidth onClick={closePhotoModal}>
              Cancel
            </Button>
            <Button fullWidth onClick={handlePhotoUpload} loading={isUploading} disabled={!selectedFile}>
              Upload Photo
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}