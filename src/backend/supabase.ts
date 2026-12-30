import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_SERVER_CONFIG, validateServerConfig, type ServerConfig } from "../game/server-config";
const url=import.meta.env.VITE_SUPABASE_URL as string|undefined;
const key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string|undefined;
export const isSupabaseConfigured=Boolean(url&&key);
export const supabase:SupabaseClient|null=isSupabaseConfigured?createClient(url!,key!,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}):null;
function api():SupabaseClient{if(!supabase)throw new Error("Cloud is not configured. Set Supabase values in .env.local.");return supabase;}
export async function registerAccount(i:{email:string;password:string;username:string}){const {data,error}=await api().auth.signUp({email:i.email.trim(),password:i.password,options:{data:{username:i.username.trim(),display_name:i.username.trim()}}});if(error)throw error;return data;}
export async function signInAccount(email:string,password:string){const {data,error}=await api().auth.signInWithPassword({email:email.trim(),password});if(error)throw error;return data;}
export async function getOwnPlayerProfile(){const a=api();const {data:u,error:ue}=await a.auth.getUser();if(ue)throw ue;if(!u.user)return null;const {data,error}=await a.from("player_profiles").select("user_id,username,display_name,created_at").eq("user_id",u.user.id).single();if(error)throw error;return data;}
export async function saveCloudProgress(saveData:Record<string,unknown>){const a=api();const {data:u,error:ue}=await a.auth.getUser();if(ue)throw ue;if(!u.user)throw new Error("Authentication required.");const {error}=await a.from("cloud_saves").upsert({user_id:u.user.id,save_data:saveData,save_version:1},{onConflict:"user_id"});if(error)throw error;}
export async function loadCloudProgress(){const a=api();const {data:u,error:ue}=await a.auth.getUser();if(ue)throw ue;if(!u.user)throw new Error("Authentication required.");const {data,error}=await a.from("cloud_saves").select("save_version,save_data,updated_at").eq("user_id",u.user.id).single();if(error)throw error;return data;}
export async function createLobby(name:string,resourceMultiplier=1,options?:{sectorsX?:number;sectorsZ?:number;maxPlayers?:number;pvp?:"enabled"|"disabled"|"safe-zones"}) {
 const multiplier=Number.isInteger(resourceMultiplier)?Math.max(1,Math.min(100,resourceMultiplier)):1;
 const serverConfig:ServerConfig={...DEFAULT_SERVER_CONFIG,name:name.trim(),maxPlayers:options?.maxPlayers??DEFAULT_SERVER_CONFIG.maxPlayers,
  map:{...DEFAULT_SERVER_CONFIG.map,sectorsX:options?.sectorsX??3,sectorsZ:options?.sectorsZ??3},
  economy:{...DEFAULT_SERVER_CONFIG.economy,resourceMultiplier:multiplier},
  combat:{...DEFAULT_SERVER_CONFIG.combat,pvp:options?.pvp??"enabled"}};
 if(!validateServerConfig(serverConfig))throw new Error("Параметры сервера не прошли проверку.");
 const {data,error}=await api().from("game_lobbies").insert({name:serverConfig.name,max_players:serverConfig.maxPlayers,resource_multiplier:multiplier,server_config:serverConfig}).select("id,name,status,max_players,resource_multiplier,server_config,created_at").single();
 if(error)throw error;
 return data;
}
export async function getOwnedLobbyConfig(lobbyId:string):Promise<ServerConfig>{
 const {data,error}=await api().rpc("siha_get_lobby_config",{p_lobby_id:lobbyId});
 if(error)throw error;
 if(!validateServerConfig(data))throw new Error("Сохранённая конфигурация сервера повреждена или устарела.");
 return data;
}
export async function updateOwnedLobbyConfig(lobbyId:string,config:ServerConfig):Promise<ServerConfig>{
 if(!validateServerConfig(config))throw new Error("Недопустимые параметры сервера.");
 const {data,error}=await api().rpc("siha_update_lobby_config",{p_lobby_id:lobbyId,p_config:config});
 if(error)throw error;
 if(!validateServerConfig(data))throw new Error("Сервер вернул некорректную конфигурацию.");
 return data;
}

export async function listOpenLobbies(){const {data,error}=await api().from("game_lobbies").select("id,name,status,max_players,created_at").eq("status","open").order("created_at",{ascending:false}).limit(25);if(error)throw error;return data;}

export async function joinLobby(lobbyId:string){const {error}=await api().rpc("siha_join_lobby",{p_lobby_id:lobbyId});if(error)throw error;}
