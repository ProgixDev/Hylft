// Back-office permission catalog. Keys must match the ones checked in the
// database (supabase/migrations/*_admin_rbac.sql) and the server admin module.

export type Permission =
  | "dashboard.view"
  | "users.view"
  | "users.manage"
  | "users.delete"
  | "workouts.view"
  | "routines.view"
  | "exercises.view"
  | "exercises.edit"
  | "food.view"
  | "food.moderate"
  | "posts.view"
  | "posts.moderate"
  | "team.view"
  | "team.manage"
  | "audit.view";

export const ALL_PERMISSIONS = "*";

// Grouped for the roles matrix: one row per section, one column per level
export const PERMISSION_SECTIONS: {
  section: string;
  permissions: { key: Permission; label: string }[];
}[] = [
  { section: "Tableau de bord", permissions: [{ key: "dashboard.view", label: "Voir" }] },
  {
    section: "Utilisateurs",
    permissions: [
      { key: "users.view", label: "Voir" },
      { key: "users.manage", label: "Suspendre / réinitialiser" },
      { key: "users.delete", label: "Supprimer" },
    ],
  },
  { section: "Séances", permissions: [{ key: "workouts.view", label: "Voir" }] },
  { section: "Routines", permissions: [{ key: "routines.view", label: "Voir" }] },
  {
    section: "Exercices mis en avant",
    permissions: [
      { key: "exercises.view", label: "Voir" },
      { key: "exercises.edit", label: "Modifier" },
    ],
  },
  {
    section: "Modération aliments",
    permissions: [
      { key: "food.view", label: "Voir" },
      { key: "food.moderate", label: "Valider / refuser" },
    ],
  },
  {
    section: "Posts",
    permissions: [
      { key: "posts.view", label: "Voir" },
      { key: "posts.moderate", label: "Modérer" },
    ],
  },
  {
    section: "Équipe & rôles",
    permissions: [
      { key: "team.view", label: "Voir" },
      { key: "team.manage", label: "Inviter / gérer" },
    ],
  },
  { section: "Journal d'audit", permissions: [{ key: "audit.view", label: "Voir" }] },
];

export function hasPermission(granted: string[], permission: Permission) {
  return granted.includes(ALL_PERMISSIONS) || granted.includes(permission);
}
