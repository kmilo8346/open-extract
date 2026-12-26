import { z } from 'zod';

const secretNameSchema = z
  .string()
  .regex(/^[A-Z0-9_]+$/, 'Secret names must be uppercase alphanumeric with underscores');

const baseManifestSchema = z.object({
  name: z.string().min(1),
  secrets: z.array(secretNameSchema).default([]),
});

export const cronSettingsSchema = z
  .object({
    schedule: z.string().min(1),
  })
  .strict();

export const cronManifestSchema = baseManifestSchema
  .extend({
    type: z.literal('cron'),
    settings: cronSettingsSchema,
  })
  .strict();

export const projectManifestSchema = z.discriminatedUnion('type', [cronManifestSchema]);

export type CronSettings = z.infer<typeof cronSettingsSchema>;
export type CronManifest = z.infer<typeof cronManifestSchema>;
export type ProjectManifest = z.infer<typeof projectManifestSchema>;
export type ProjectType = ProjectManifest['type'];

export type ResolvedProject<T extends ProjectManifest = ProjectManifest> = T & {
  project: string;
  root: string;
  secrets_flag: string;
  has_migrations: boolean;
};

export type AffectedByType = {
  [K in ProjectType]?: Array<ResolvedProject<Extract<ProjectManifest, { type: K }>>>;
};
