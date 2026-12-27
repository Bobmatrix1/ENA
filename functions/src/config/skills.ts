import type { SkillDoc } from '../types/domain';
import type { DbAdapter } from '../services/firestoreAdapter';

export const COMMUNITY_QUALIFICATION_POINTS = 300;
export const POINTS_PER_REFERRAL = 10;

const CATALOGUE: Array<{ name: string; category: SkillDoc['category'] }> = [
  // Technology
  { name: 'Web Development', category: 'Technology' },
  { name: 'Mobile App Development', category: 'Technology' },
  { name: 'UI/UX Design', category: 'Technology' },
  { name: 'Graphic Design', category: 'Technology' },
  { name: 'Data Analysis', category: 'Technology' },
  { name: 'Cybersecurity', category: 'Technology' },
  { name: 'Artificial Intelligence', category: 'Technology' },
  { name: 'Digital Marketing', category: 'Technology' },
  { name: 'Video Editing', category: 'Technology' },
  // Business & Entrepreneurship
  { name: 'Business Management', category: 'Business & Entrepreneurship' },
  { name: 'Sales and Marketing', category: 'Business & Entrepreneurship' },
  { name: 'Entrepreneurship', category: 'Business & Entrepreneurship' },
  { name: 'E-commerce Management', category: 'Business & Entrepreneurship' },
  { name: 'Project Management', category: 'Business & Entrepreneurship' },
  { name: 'Business Branding', category: 'Business & Entrepreneurship' },
  // Creative Skills
  { name: 'Photography', category: 'Creative Skills' },
  { name: 'Videography', category: 'Creative Skills' },
  { name: 'Content Creation', category: 'Creative Skills' },
  { name: 'Social Media Management', category: 'Creative Skills' },
  { name: 'Copywriting', category: 'Creative Skills' },
  { name: 'Animation', category: 'Creative Skills' },
  // Practical Skills
  { name: 'Fashion Design', category: 'Practical Skills' },
  { name: 'Makeup Artistry', category: 'Practical Skills' },
  { name: 'Hair Styling', category: 'Practical Skills' },
  { name: 'Electrical Installation', category: 'Practical Skills' },
  { name: 'Phone Repairs', category: 'Practical Skills' },
];

export function skillIdFor(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export async function ensureSkillsSeed(db: DbAdapter): Promise<void> {
  const existing = await db.listAll<SkillDoc>('skills');
  if (existing.length > 0) return;
  const now = new Date().toISOString();
  for (const item of CATALOGUE) {
    const id = skillIdFor(item.name);
    await db.setDoc('skills', id, {
      skillId: id,
      name: item.name,
      category: item.category,
      isActive: true,
      createdAt: now,
    } as SkillDoc);
  }
}
