import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Missing Supabase environment variables. Create app/.env.local with NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see env.example), then restart npm run dev.'
  );
}

if (supabaseAnonKey.startsWith('sb_secret_')) {
  throw new Error(
    'NEXT_PUBLIC_SUPABASE_ANON_KEY must be a publishable key. Secret keys belong only in server-side environment variables.'
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
