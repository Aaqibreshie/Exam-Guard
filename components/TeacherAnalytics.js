'use client';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell, ReferenceLine } from 'recharts';
import { motion } from 'framer-motion';

function SingleLineYAxisTick({ x = 0, y = 0, payload }) {
  const raw = String(payload?.value || '').replace(/\s+/g, ' ').trim();
  const text = raw.length > 21 ? `${raw.slice(0, 20)}…` : raw;
  return (
    <text x={x - 6} y={y} dy={4} textAnchor="end" fill="#475569" fontSize={11} fontWeight={500}>
      {text}
    </text>
  );
}

export default function TeacherAnalytics({ examStats = [], questionStats = [] }) {

  const CustomExamTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div style={{ background: '#020617', border: '1px solid #1e293b', padding: '12px', borderRadius: '8px', color: '#fff', maxWidth: '300px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.5)' }}>
          <p style={{ margin: '0 0 8px 0', fontWeight: 'bold', fontSize: '0.9rem', lineHeight: '1.4' }}>{data.fullName || data.name}</p>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: '#94a3b8' }}>
            <span>Class Average:</span>
            <span style={{ color: payload[0].fill, fontWeight: 'bold', marginLeft: '12px' }}>{data.average}%</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: '#94a3b8', marginTop: '4px' }}>
            <span>Submissions:</span>
            <span>{data.submissions}</span>
          </div>
        </div>
      );
    }
    return null;
  };

  const CustomQuestionTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div style={{ background: '#020617', border: '1px solid #1e293b', padding: '12px', borderRadius: '8px', color: '#fff', maxWidth: '300px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.5)' }}>
          <p style={{ margin: '0 0 8px 0', fontWeight: 'bold', fontSize: '0.9rem', lineHeight: '1.4', wordBreak: 'break-word' }}>{data.fullName || data.shortName}</p>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: '#94a3b8' }}>
            <span>Success Rate:</span>
            <span style={{ color: payload[0].fill, fontWeight: 'bold', marginLeft: '12px' }}>{data.successRate}%</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: '#94a3b8', marginTop: '4px' }}>
            <span>Total Attempts:</span>
            <span>{data.total}</span>
          </div>
        </div>
      );
    }
    return null;
  };

  if (examStats.length === 0) return null;

  const examNameById = Object.fromEntries(examStats.map((e) => [e.examId || e.name, e.name]));

  return (
    <div style={{ marginTop: '32px', marginBottom: '36px' }}>
      <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', marginBottom: '18px' }}>
        Advanced Analytics
      </h2>
      
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '24px' }}>
        
        {/* Exam Performance Chart */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="glass-card-static" 
          style={{ padding: '24px', background: '#ffffff', border: '1px solid #e2e8f0' }}
        >
          <h3 style={{ fontSize: '1.05rem', color: '#0f172a', marginBottom: '4px', fontWeight: 700 }}>Class Averages</h3>
          <p style={{ color: '#64748b', fontSize: '0.85rem', marginBottom: '20px' }}>Average score per exam across completed submissions</p>
          
          <div style={{ height: '300px', width: '100%' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={examStats} margin={{ top: 24, right: 16, left: -12, bottom: 22 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="examId"
                  stroke="#64748b"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  interval={0}
                  angle={examStats.length > 5 ? -18 : 0}
                  textAnchor={examStats.length > 5 ? 'end' : 'middle'}
                  height={examStats.length > 5 ? 58 : 34}
                  tickFormatter={(val) => {
                    const s = String(examNameById[val] || val || '');
                    return s.length > 13 ? `${s.slice(0, 12)}…` : s;
                  }}
                />
                <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} domain={[0, 100]} />
                <ReferenceLine y={50} stroke="#cbd5e1" strokeDasharray="4 4" label={{ value: '50% Pass', position: 'insideTopRight', fill: '#64748b', fontSize: 10, fontWeight: 600 }} />
                <Tooltip content={<CustomExamTooltip />} cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }} />
                <Bar dataKey="average" radius={[6, 6, 0, 0]} minPointSize={5} label={{ position: 'top', fill: '#475569', fontSize: 11, fontWeight: 600, formatter: (val) => val + '%' }}>
                  {examStats.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.average >= 70 ? '#10b981' : (entry.average >= 50 ? '#f59e0b' : '#ef4444')} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </motion.div>

        {/* Question Difficulty Chart */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          className="glass-card-static" 
          style={{ padding: '24px', background: '#ffffff', border: '1px solid #e2e8f0' }}
        >
          <h3 style={{ fontSize: '1.05rem', color: '#0f172a', marginBottom: '4px', fontWeight: 700 }}>Question Difficulty</h3>
          <p style={{ color: '#64748b', fontSize: '0.85rem', marginBottom: '20px' }}>Lowest accuracy graded questions across your exams</p>
          
          {questionStats.length > 0 ? (
            <div style={{ height: '300px', width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={questionStats} layout="vertical" margin={{ top: 4, right: 40, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={true} vertical={false} />
                  <XAxis type="number" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} domain={[0, 100]} />
                  <YAxis
                    dataKey="shortName"
                    type="category"
                    stroke="#475569"
                    tickLine={false}
                    axisLine={false}
                    width={158}
                    tick={<SingleLineYAxisTick />}
                  />
                  <ReferenceLine x={50} stroke="#cbd5e1" strokeDasharray="4 4" />
                  <Tooltip content={<CustomQuestionTooltip />} cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }} />
                  <Bar
                    dataKey="successRate"
                    radius={[0, 6, 6, 0]}
                    barSize={20}
                    minPointSize={6}
                    background={{ fill: '#f1f5f9', radius: 6 }}
                    label={{ position: 'right', fill: '#475569', fontSize: 12, fontWeight: 600, formatter: (val) => val + '%' }}
                  >
                    {questionStats.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.successRate >= 70 ? '#10b981' : (entry.successRate >= 50 ? '#f59e0b' : '#ef4444')} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div style={{ height: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b' }}>
              Not enough graded question data yet.
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
}
