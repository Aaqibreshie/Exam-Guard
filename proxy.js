import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';

const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
const supabaseUrl = rawUrl.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';

export async function proxy(request) {
  let response = NextResponse.next({
    request: { headers: request.headers },
  });

  const { pathname } = request.nextUrl;

  // If Supabase environment variables are not configured yet, allow the page to render
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return response;
  }

  try {
    const supabase = createServerClient(
      supabaseUrl,
      supabaseAnonKey,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value)
            );
            response = NextResponse.next({ request });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    const redirectWithCookies = (targetPath) => {
      const redirectRes = NextResponse.redirect(new URL(targetPath, request.url));
      response.cookies.getAll().forEach((cookie) => {
        redirectRes.cookies.set(cookie);
      });
      return redirectRes;
    };

    const { data: { user } } = await supabase.auth.getUser();

    // Redirect unauthenticated users away from dashboard
    if (!user && pathname.startsWith('/dashboard')) {
      return redirectWithCookies('/login');
    }

    let role = 'student';
    if (user) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single();
      role = String(profile?.role || user.app_metadata?.role || 'student').trim().toLowerCase();
    }
    const isInstructor = role === 'teacher' || role === 'admin';

    // Redirect authenticated users away from login page
    if (user && pathname === '/login') {
      const target = isInstructor ? '/dashboard/teacher' : '/dashboard/student';
      return redirectWithCookies(target);
    }

    if (user && pathname.startsWith('/dashboard')) {
      // Redirect /dashboard to appropriate sub-route
      if (pathname === '/dashboard' || pathname === '/dashboard/') {
        const target = isInstructor ? '/dashboard/teacher' : '/dashboard/student';
        return redirectWithCookies(target);
      }

      // Prevent cross-role access
      if (pathname.startsWith('/dashboard/teacher') && !isInstructor) {
        return redirectWithCookies('/dashboard/student');
      }
      if (pathname.startsWith('/dashboard/student') && isInstructor) {
        return redirectWithCookies('/dashboard/teacher');
      }
    }
  } catch (err) {
    console.error('Proxy execution error:', err);
    if (pathname.startsWith('/dashboard')) {
      return NextResponse.redirect(new URL('/login', request.url));
    }
  }

  return response;
}

export const config = {
  matcher: [
    '/dashboard',
    '/dashboard/:path*',
    '/login',
  ],
};
