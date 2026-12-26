import { z } from 'zod';

// Same rules as the API (createGroupSchema / updateGroupSchema), which stays authoritative.
export const groupFormSchema = z.object({
  name: z.string().trim().min(1, 'Group name is required').max(80, 'Name must be at most 80 characters'),
  description: z.string().max(300, 'Description must be at most 300 characters').optional(),
});

export type GroupForm = z.infer<typeof groupFormSchema>;
