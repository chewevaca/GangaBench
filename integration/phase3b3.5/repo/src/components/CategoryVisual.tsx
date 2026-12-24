import {useState} from 'react';
import {Cpu, HardDrive, MemoryStick, Monitor} from 'lucide-react';
import {HardwareCategory} from '../types/hardware';
import {CATEGORY_MAP} from '../data/stores';

interface CategoryVisualProps {
  category: HardwareCategory;
  className?: string;
}

function CategoryIcon({category, className}: {category: HardwareCategory; className?: string}) {
  switch (category) {
    case 'CPU':
      return <Cpu className={className} />;
    case 'Video Card':
      return <Monitor className={className} />;
    case 'Hard Drive':
      return <HardDrive className={className} />;
    case 'RAM':
      return <MemoryStick className={className} />;
  }
}

export function CategoryVisual({category, className = ''}: CategoryVisualProps) {
  const [failed, setFailed] = useState(false);
  const meta = CATEGORY_MAP[category];

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#EEF1F5] text-[#475569] ${className}`}
        role="img"
        aria-label={meta.imageAlt}
      >
        <CategoryIcon category={category} className="h-10 w-10 stroke-[1.5]" />
        <span className="mt-2 text-xs font-medium text-[#64748B]">{meta.spanishTitle}</span>
      </div>
    );
  }

  return (
    <div className={`overflow-hidden bg-[#ECEFF3] ${className}`}>
      <img
        src={meta.imageUrl}
        alt={meta.imageAlt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover"
      />
    </div>
  );
}
