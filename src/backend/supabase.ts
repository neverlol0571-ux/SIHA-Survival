import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

if (!url || !publishableKey) {
  throw new Error(
    "Missing Supabase configuration. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.",
  );
}

export const supabase: SupabaseClient = createClient(url, publishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export async function registerAccount(input: {
  email: string;
  password: string;
  username: string;
  displayName?: string;
}) {
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim(),
    password: input.password,
    options: {
      data: {
        username: input.username.trim(),
        display_name: (input.displayName ?? input.username).trim(),
      },
    },
  });
  if (error) throw error;
  return data;
}

export async function signInAccount(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signOutAccount() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function getOwnPlayerProfile() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) return null;

  const { data, error } = await supabase
    .from("player_profiles")
    .select("user_id, username, display_name, created_at")
    .eq("user_id", userData.user.id)
    .single();

  if (error) throw error;
  return data;
}

export async function saveCloudProgress(saveData: Record<string, unknown>) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error("Authentication required.");

  const { error } = await supabase
    .from("cloud_saves")
    .upsert(
      { user_id: userData.user.id, save_data: saveData, save_version: 1 },
      { onConflict: "user_id" },
    );

  if (error) throw error;
}

export async function loadCloudProgress() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error("Authentication required.");

  const { data, error } = await supabase
    .from("cloud_saves")
    .select("save_version, save_data, updated_at")
    .eq("user_id", userData.user.id)
    .single();

  if (error) throw error;
  return data;
}
