import {ExternalLink} from 'lucide-react';
import {GroundedSource} from '../types/hardware';

interface SourcesStripProps {
  sources: GroundedSource[];
  title?: string;
}

export function SourcesStrip({
  sources,
  title = 'Fuentes consultadas en tiempo real',
}: SourcesStripProps) {
  if (sources.length === 0) {
    return null;
  }

  return (
    <section className="mt-5 rounded-2xl border border-[#E2E6EC] bg-white p-4 md:p-5">
      <h3 className="text-xs font-semibold text-[#0F172A]">{title}</h3>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
        {sources.map((source) => (
          <a
            key={source.url}
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex max-w-full items-center gap-1 text-xs text-[#0E5A8A] underline-offset-4 hover:underline"
          >
            <span className="truncate">{source.title}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        ))}
      </div>
    </section>
  );
}
