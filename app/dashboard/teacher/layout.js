import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Navbar from '@/components/Navbar';
import DashboardFooter from '@/components/DashboardFooter';

export default async function TeacherDashboardLayout({ children }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name, subject')
    .eq('id', user.id)
    .single();

  const userRole = String(profile?.role || user.app_metadata?.role || 'student').trim().toLowerCase();
  if (userRole !== 'teacher' && userRole !== 'admin') {
    redirect('/dashboard/student');
  }

  const teacherProfile = {
    id: user.id,
    full_name: profile?.full_name || user.user_metadata?.full_name || 'Instructor',
    role: userRole,
    subject: profile?.subject ?? user.user_metadata?.subject
  };

  return (
    <div className="dashboard-layout">
      <Navbar user={teacherProfile} />
      <main className="dashboard-content">
        {children}
      </main>
      <DashboardFooter />
    </div>
  );
}
