import {Cpu, HardDrive, MemoryStick, Monitor} from 'lucide-react';
import {HardwareCategory} from '../types/hardware';
import {CATEGORY_LIST} from '../data/stores';

interface BottomCategoryBarProps {
  activeCategory: HardwareCategory;
  onSelectCategory: (category: HardwareCategory) => void;
}

function TabIcon({category, active}: {category: HardwareCategory; active: boolean}) {
  const iconClass = `h-5 w-5 ${active ? 'stroke-[2.25]' : 'stroke-[1.75]'}`;
  switch (category) {
    case 'CPU':
      return <Cpu className={iconClass} />;
    case 'Video Card':
      return <Monitor className={iconClass} />;
    case 'Hard Drive':
      return <HardDrive className={iconClass} />;
    case 'RAM':
      return <MemoryStick className={iconClass} />;
  }
}

export function BottomCategoryBar({
  activeCategory,
  onSelectCategory,
}: BottomCategoryBarProps) {
  return (
    <nav
      aria-label="Categorías principales"
      className="fixed bottom-0 left-0 right-0 z-40 border-t border-[#E2E6EC] bg-white/95 backdrop-blur-md pb-safe md:hidden"
    >
      <div className="grid h-14 grid-cols-4 items-center">
        {CATEGORY_LIST.map((category) => {
          const isActive = category.id === activeCategory;
          return (
            <button
              key={category.id}
              type="button"
              onClick={() => onSelectCategory(category.id)}
              className={`flex h-full min-h-[44px] flex-col items-center justify-center gap-0.5 px-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0E5A8A] ${
                isActive ? 'text-[#0E5A8A]' : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <TabIcon category={category.id} active={isActive} />
              <span className="max-w-full truncate text-[10px] font-medium leading-none tracking-tight whitespace-nowrap sm:text-[11px]">
                {category.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
