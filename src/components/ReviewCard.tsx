import { Star, Quote } from 'lucide-react';

interface ReviewCardProps {
  name: string;
  country: string;
  flag?: string;
  text: string;
  rating: string;
  source?: string;
  /** Set for reviews left through the booking's private link. */
  verifiedLabel?: string;
  /** Set when `text` is a translation of what the guest wrote. */
  translatedLabel?: string;
}

export default function ReviewCard({ name, country, text, rating, source, verifiedLabel, flag, translatedLabel }: ReviewCardProps) {
  return (
    <div className="bg-white rounded-2xl p-6 lg:p-8 shadow-sm border border-gray-100 hover:shadow-md transition-shadow">
      <div className="flex items-start justify-between mb-4">
        <Quote size={24} className="text-sand/40" />
        <div className="flex items-center gap-2">
          {verifiedLabel ? (
            <span className="text-xs text-emerald-700 font-medium">✓ {verifiedLabel}</span>
          ) : (
            source && <span className="text-xs text-gray-500 font-medium">{source}</span>
          )}
          <div className="flex items-center gap-1 bg-accent/10 px-3 py-1 rounded-full">
            <Star size={14} className="text-accent fill-accent" />
            <span className="text-sm font-semibold text-accent">{rating}</span>
          </div>
        </div>
      </div>
      <div className="mb-6">
        <p className="text-gray-700 leading-relaxed text-sm lg:text-base">{text}</p>
        {translatedLabel && <p className="mt-2 text-xs text-gray-500">{translatedLabel}</p>}
      </div>
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center">
          <span className="text-primary font-semibold text-sm">{name[0]}</span>
        </div>
        <div>
          <p className="font-medium text-gray-900 text-sm">{name}</p>
          {country && <p className="text-gray-500 text-xs">{flag} {country}</p>}
        </div>
      </div>
    </div>
  );
}
