import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type {
  CandidateProfile,
  PersonTraceResultBundle,
  SnapshotDiff,
} from '../types/persontrace';
import { buildPersonDossierMarkdown, formatPhotoAppearanceLines } from './searchHelpers';
import { normalizeSourceUrlKey } from './caseNotesStore';
import { classifySourceCategory } from './entityExtractors';

export interface DossierExportOptions {
  investigatorNotes?: string;
  hiddenUrls?: string[];
  avatarDataUrl?: string | null;
  timelineChartDataUrl?: string | null;
  graphChartDataUrl?: string | null;
}

async function captureSvgElementAsPngDataUrl(selector: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const svgEl = document.querySelector(selector) as SVGSVGElement | null;
  if (!svgEl) return null;
  try {
    const viewBox = svgEl.getAttribute('viewBox');
    let w = 640;
    let h = 220;
    if (viewBox) {
      const parts = viewBox.split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        w = parts[2];
        h = parts[3];
      }
    } else {
      const rect = svgEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        w = Math.round(rect.width);
        h = Math.round(rect.height);
      }
    }

    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));

    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(clone);
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const blobUrl = URL.createObjectURL(svgBlob);

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('SVG rasterize failed'));
        el.src = blobUrl;
      });
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#141311';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/png');
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    return null;
  }
}

async function fetchAvatarAsDataUrl(rawUrl?: string | null): Promise<string | null> {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  if (rawUrl.startsWith('data:image/')) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  try {
    const resp = await fetch(`/api/avatar-proxy?url=${encodeURIComponent(rawUrl)}`);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    if (!blob.type.startsWith('image/') || blob.size > 2 * 1024 * 1024) return null;
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function buildDossierSlug(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile
): string {
  const raw =
    selectedCandidate?.label ||
    bundle.seed.fullName ||
    bundle.seed.alias ||
    bundle.seed.domain ||
    bundle.seed.email ||
    'subject';
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'subject'
  );
}

function createPersonTracePdfDoc(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile,
  snapshotDiff?: SnapshotDiff,
  exportOptions?: DossierExportOptions
): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 44;
  const maxWidth = pageWidth - marginX * 2;
  let cursorY = 48;

  const subjectLabel =
    selectedCandidate?.label ||
    bundle.seed.fullName ||
    bundle.seed.alias ||
    bundle.seed.email ||
    bundle.seed.domain ||
    'Unspecified Subject';

  const drawHeader = (subtitle: string) => {
    doc.setFillColor(26, 25, 23);
    doc.rect(0, 0, pageWidth, 82, 'F');
    doc.setFillColor(217, 119, 87);
    doc.rect(0, 79, pageWidth, 3, 'F');

    doc.setTextColor(217, 119, 87);
    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.text('PERSON TRACE // OPEN-SOURCE FOOTPRINT RESEARCH', marginX, 24);

    doc.setTextColor(236, 234, 228);
    doc.setFont('times', 'bold');
    doc.setFontSize(17.5);
    doc.text(`Subject Dossier: ${subjectLabel.slice(0, 46)}`, marginX, 46);

    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(196, 192, 183);
    const headerMeta = selectedCandidate
      ? `${subtitle.toUpperCase()}  |  CONFIDENCE: ${selectedCandidate.confidence}%  |  GENERATED: ${bundle.createdAt.slice(0, 19).replace('T', ' ')} UTC`
      : `${subtitle.toUpperCase()}  |  MODE: ${bundle.mode.toUpperCase()}  |  GENERATED: ${bundle.createdAt.slice(0, 19).replace('T', ' ')} UTC`;
    doc.text(headerMeta, marginX, 64);
    cursorY = 102;
  };

  const ensureSpace = (needed: number, subtitle = 'Public-Footprint Findings (Continued)') => {
    if (cursorY + needed > pageHeight - 54) {
      doc.addPage();
      drawHeader(subtitle);
    }
  };

  const drawSection = (title: string) => {
    ensureSpace(34);
    cursorY += 4;
    doc.setFillColor(244, 241, 234);
    doc.rect(marginX, cursorY - 12, maxWidth, 22, 'F');
    doc.setDrawColor(217, 119, 87);
    doc.setLineWidth(2);
    doc.line(marginX, cursorY - 12, marginX, cursorY + 10);

    doc.setFont('times', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(26, 25, 23);
    doc.text(title, marginX + 10, cursorY + 3);
    cursorY += 22;
  };

  drawHeader(
    selectedCandidate
      ? 'Section 1 · Disambiguated Candidate Profile'
      : 'Section 1 · Seed Identifiers & Grounded Synthesis'
  );

  // Disclaimer banner
  doc.setFillColor(250, 243, 238);
  doc.setDrawColor(217, 119, 87);
  doc.setLineWidth(0.6);
  doc.roundedRect(marginX, cursorY - 8, maxWidth, 28, 3, 3, 'FD');
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.2);
  doc.setTextColor(115, 62, 42);
  doc.text(
    'Disclaimer: Person Trace is for open-source research and educational use only. Not an FCRA consumer reporting or hiring/screening tool.',
    marginX + 10,
    cursorY + 9,
    { maxWidth: maxWidth - 20 }
  );
  cursorY += 34;

  // Seed / Candidate Identity card + embedded portrait (uploaded or resolved via proxy)
  const hiddenSet = new Set(
    (exportOptions?.hiddenUrls || []).map(normalizeSourceUrlKey).filter(Boolean)
  );
  const photoData =
    exportOptions?.avatarDataUrl ||
    bundle.seed.profilePhotoDataUrl ||
    null;
  const hasEmbedPhoto = Boolean(photoData && photoData.startsWith('data:image/'));
  const descLine =
    selectedCandidate?.subjectDescription || bundle.subjectDescription || '';
  const identityLines = selectedCandidate
    ? [
        `Candidate: ${selectedCandidate.label}`,
        ...(descLine ? [`Description: ${descLine}`] : []),
        `Confidence: ${selectedCandidate.confidence}% (${selectedCandidate.sources.filter((s) => !hiddenSet.has(normalizeSourceUrlKey(s.url))).length} curated sources)`,
        `Roles: ${selectedCandidate.roles.join(', ') || '—'}`,
        `Locations: ${selectedCandidate.locations.join(', ') || '—'}`,
        `Usernames: ${selectedCandidate.usernames.join(', ') || '—'}`,
      ]
    : [
        `Full Name: ${bundle.seed.fullName || '—'}`,
        ...(descLine ? [`Description: ${descLine}`] : []),
        `Alias / Username: ${bundle.seed.alias || '—'}`,
        `Email: ${bundle.seed.email || '—'}`,
        `Domain: ${bundle.seed.domain || '—'}`,
        bundle.dHashStatus.hasPhoto
          ? `dHash (64-bit): ${bundle.dHashStatus.dHashHex || 'n/a'}  |  Local Cache: ${bundle.dHashStatus.localCacheHit ? `HIT (dist ${bundle.dHashStatus.localHammingDistance ?? 0})` : 'MISS'}  |  Server Cache: ${bundle.dHashStatus.serverCacheHit ? `HIT (dist ${bundle.dHashStatus.serverHammingDistance ?? 0})` : 'MISS'}`
          : 'Profile Photo: None uploaded',
      ];
  const cardH = Math.max(hasEmbedPhoto ? 104 : 84, identityLines.length * 14.5 + 22);

  doc.setFillColor(248, 246, 241);
  doc.setDrawColor(218, 214, 206);
  doc.roundedRect(marginX, cursorY, maxWidth, cardH, 4, 4, 'FD');

  let textX = marginX + 12;
  if (hasEmbedPhoto && photoData) {
    try {
      const fmt = photoData.startsWith('data:image/png')
        ? 'PNG'
        : photoData.startsWith('data:image/webp')
          ? 'WEBP'
          : 'JPEG';
      doc.addImage(photoData, fmt, marginX + 10, cursorY + 10, 84, 84, undefined, 'FAST');
      textX = marginX + 108;
    } catch {
      textX = marginX + 12;
    }
  } else {
    // Clean initials monogram tile fallback
    const initials = subjectLabel
      .split(/[—–|]/)[0]
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0] || '')
      .join('')
      .toUpperCase() || 'PT';
    doc.setFillColor(26, 25, 23);
    doc.roundedRect(marginX + 10, cursorY + 10, 60, 60, 5, 5, 'F');
    doc.setTextColor(217, 119, 87);
    doc.setFont('times', 'bold');
    doc.setFontSize(22);
    doc.text(initials, marginX + 40, cursorY + 47, { align: 'center' });
    textX = marginX + 84;
  }

  doc.setFont('courier', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(40, 38, 35);
  let lineY = cursorY + 19;
  for (const s of identityLines) {
    const wrapped: string[] = doc.splitTextToSize(s, maxWidth - (textX - marginX) - 10);
    doc.text(wrapped[0] || s, textX, lineY);
    lineY += 14.5;
  }
  cursorY += cardH + 16;

  // Investigator Notes (when present)
  const cleanNotes = (exportOptions?.investigatorNotes || '').trim();
  if (cleanNotes) {
    drawSection('Investigator Notes');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.2);
    doc.setTextColor(45, 42, 39);
    const noteLines: string[] = doc.splitTextToSize(cleanNotes, maxWidth - 16);
    const noteH = noteLines.length * 12.5 + 14;
    ensureSpace(noteH + 6, 'Investigator Notes');
    doc.setFillColor(251, 248, 242);
    doc.setDrawColor(217, 119, 87);
    doc.setLineWidth(0.5);
    doc.roundedRect(marginX, cursorY - 8, maxWidth, noteH, 3, 3, 'FD');
    doc.text(noteLines, marginX + 8, cursorY + 4);
    cursorY += noteH + 10;
  }

  // Synthesis
  drawSection(selectedCandidate ? 'Candidate Summary' : 'Executive Synthesis');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(26, 25, 23);
  doc.text(
    selectedCandidate
      ? `${selectedCandidate.label}  ·  Confidence: ${selectedCandidate.confidence}%`
      : `${bundle.likelyIdentity}  ·  Confidence: ${bundle.confidenceLevel}`,
    marginX,
    cursorY
  );
  cursorY += 15;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(45, 42, 39);
  const summaryLines: string[] = doc.splitTextToSize(
    bundle.synthesisReport ? [bundle.synthesisReport.headline, ...bundle.synthesisReport.findings.map((f) => `- ${f.text}`), ...(bundle.synthesisReport.unknowns.length ? [`Unknowns: ${bundle.synthesisReport.unknowns.join(' ')}`] : []), `Coverage: ${bundle.synthesisReport.coverage.note}`].join('\n') : selectedCandidate?.summary || bundle.summary || 'No summary generated.',
    maxWidth
  );
  ensureSpace(summaryLines.length * 13 + 12);
  doc.text(summaryLines, marginX, cursorY);
  cursorY += summaryLines.length * 13 + 12;

  // Match Signals Breakdown (when exporting a disambiguated candidate)
  if (selectedCandidate) {
    drawSection(`Match Signals Breakdown (${selectedCandidate.signals.length})`);
    if (selectedCandidate.signals.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9);
      doc.setTextColor(115, 110, 102);
      doc.text('No explicit corroborating signals recorded for this candidate.', marginX, cursorY);
      cursorY += 16;
    } else {
      for (const sig of selectedCandidate.signals) {
        const line = `[${sig.type}]  weight ${sig.weight.toFixed(2)}  —  ${sig.value}`;
        const wrapped: string[] = doc.splitTextToSize(line, maxWidth - 16);
        const boxH = wrapped.length * 11 + 10;
        ensureSpace(boxH + 4);
        doc.setFillColor(246, 243, 238);
        doc.setDrawColor(218, 214, 206);
        doc.setLineWidth(0.5);
        doc.roundedRect(marginX, cursorY - 9, maxWidth, boxH, 3, 3, 'FD');
        doc.setFont('courier', 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(58, 55, 50);
        doc.text(wrapped, marginX + 8, cursorY + 2);
        cursorY += boxH + 4;
      }
      cursorY += 6;
    }
  }

  // Photo appearance (AI-estimated; labeling travels with the data)
  const appearanceLines = formatPhotoAppearanceLines(bundle.photoAppearance);
  if (appearanceLines.length > 0) {
    drawSection('Photo Appearance (AI-estimated, may be wrong)');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(45, 42, 39);
    for (const line of appearanceLines) {
      const wrapped: string[] = doc.splitTextToSize(`- ${line}`, maxWidth);
      ensureSpace(wrapped.length * 12 + 4, 'Photo Appearance');
      doc.text(wrapped, marginX, cursorY);
      cursorY += wrapped.length * 12 + 2;
    }
    cursorY += 6;
  }

  // Verified Identifier Pivots section
  if (bundle.pivots) {
    const foundUsers = bundle.pivots.usernames.filter((u) => u.status === 'found');
    const hasEmailPivot = Boolean(bundle.pivots.email);
    const hasDomainPivot = Boolean(bundle.pivots.domain);
    if (foundUsers.length > 0 || hasEmailPivot || hasDomainPivot) {
      drawSection('Identifier Pivots (corroborated first; leads labeled)');
      const pivotLines: string[] = [];
      for (const u of foundUsers) {
        pivotLines.push(
          `[${(u.derivedFromName && !u.corroborated) || (u.expansionDepth === 2 && !u.corroborated) ? 'LEAD ' : ''}${u.platform}] @${u.handle}  |  ${u.url}${u.createdAt ? `  |  Created ${u.createdAt.slice(0, 10)}` : ''}`
        );
      }
      if (bundle.pivots.email) {
        const e = bundle.pivots.email;
        pivotLines.push(
          `[Email] ${e.email}  |  Gravatar: ${e.gravatarFound ? 'FOUND' : 'NONE'}  |  OpenPGP: ${e.pgpKeyFound ? `FOUND${e.pgpFingerprint ? ` (${e.pgpFingerprint.slice(-8)})` : ''}` : 'NONE'}  |  Provider: ${e.providerHint || 'Unknown'}${e.disposableLikely ? '  |  DISPOSABLE LIKELY' : ''}`
        );
      }
      if (bundle.pivots.domain) {
        const d = bundle.pivots.domain;
        pivotLines.push(
          `[Domain] ${d.domain}${d.rdapCreatedAt ? `  |  Registered ${d.rdapCreatedAt.slice(0, 10)}` : ''}${d.wayback?.earliestArchiveDate ? `  |  Wayback ${d.wayback.earliestArchiveDate}` : ''}${d.rdapRegistrar ? `  |  Registrar: ${d.rdapRegistrar}` : ''}${d.resolvedIps.length > 0 ? `  |  IPs: ${d.resolvedIps.slice(0, 3).join(', ')}` : ''}`
        );
      }
      for (const pl of pivotLines) {
        const wrapped: string[] = doc.splitTextToSize(pl, maxWidth - 16);
        const boxH = wrapped.length * 10.5 + 9;
        ensureSpace(boxH + 4, 'Identifier Pivots');
        doc.setFillColor(246, 243, 238);
        doc.setDrawColor(218, 214, 206);
        doc.setLineWidth(0.5);
        doc.roundedRect(marginX, cursorY - 8, maxWidth, boxH, 3, 3, 'FD');
        doc.setFont('courier', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(45, 42, 39);
        doc.text(wrapped, marginX + 8, cursorY + 2);
        cursorY += boxH + 4;
      }
      cursorY += 6;
    }

    // Visual Charts (embedded PNG snapshots of active D3 SVG visualizations)
    if (exportOptions?.timelineChartDataUrl || exportOptions?.graphChartDataUrl) {
      if (exportOptions.timelineChartDataUrl) {
        const chartH = 140;
        ensureSpace(chartH + 34, 'Visual Chronology Chart');
        drawSection('Chronological Timeline Chart');
        try {
          doc.addImage(
            exportOptions.timelineChartDataUrl,
            'PNG',
            marginX,
            cursorY - 4,
            maxWidth,
            chartH,
            undefined,
            'FAST'
          );
          cursorY += chartH + 10;
        } catch {
          // skip malformed image gracefully
        }
      }
      if (exportOptions.graphChartDataUrl) {
        const chartH = 215;
        ensureSpace(chartH + 34, 'Entity Relationship Graph');
        drawSection('Entity Relationship Graph');
        try {
          doc.addImage(
            exportOptions.graphChartDataUrl,
            'PNG',
            marginX,
            cursorY - 4,
            maxWidth,
            chartH,
            undefined,
            'FAST'
          );
          cursorY += chartH + 10;
        } catch {
          // skip malformed image gracefully
        }
      }
    }

    // Chronological Timeline Table
    if (bundle.pivots.timelineEvents.length > 0) {
      drawSection(`Chronological Timeline (${bundle.pivots.timelineEvents.length})`);
      ensureSpace(24, 'Chronological Timeline');
      doc.setFillColor(238, 234, 226);
      doc.rect(marginX, cursorY - 9, maxWidth, 17, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(7.6);
      doc.setTextColor(58, 55, 50);
      doc.text('DATE', marginX + 6, cursorY + 2);
      doc.text('CATEGORY', marginX + 74, cursorY + 2);
      doc.text('EVENT', marginX + 166, cursorY + 2);
      doc.text('CONF', pageWidth - marginX - 30, cursorY + 2);
      cursorY += 14;

      for (const ev of bundle.pivots.timelineEvents.slice(0, 24)) {
        const labelLines: string[] = doc.splitTextToSize(ev.label, maxWidth - 208);
        const rowH = Math.max(15, labelLines.length * 10 + 6);
        ensureSpace(rowH + 4, 'Chronological Timeline');
        doc.setDrawColor(225, 221, 214);
        doc.setLineWidth(0.4);
        doc.line(marginX, cursorY + rowH - 5, pageWidth - marginX, cursorY + rowH - 5);

        doc.setFont('courier', 'normal');
        doc.setFontSize(7.4);
        doc.setTextColor(45, 42, 39);
        doc.text(ev.date, marginX + 6, cursorY + 4);
        doc.text(ev.category.slice(0, 17), marginX + 74, cursorY + 4);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.8);
        doc.text(labelLines, marginX + 166, cursorY + 4);
        doc.setFont('courier', 'normal');
        doc.setFontSize(7.4);
        doc.text(`${ev.confidence}%`, pageWidth - marginX - 30, cursorY + 4);
        cursorY += rowH;
      }
      cursorY += 8;
    }
  }

  // Footprint Changes Since Last Snapshot (when active comparison exists)
  if (snapshotDiff) {
    const diffLines: string[] = [
      ...snapshotDiff.addedUsernames.map((u) => `[ADDED] ${u}`),
      ...snapshotDiff.removedUsernames.map((u) => `[REMOVED] ${u}`),
      ...snapshotDiff.dnsChanges.map((d) => `[DNS/RDAP] ${d}`),
      ...snapshotDiff.confidenceShifts.map(
        (c) => `[CONFIDENCE] ${c.label}: ${c.before}% -> ${c.after}% (${c.delta > 0 ? `+${c.delta}` : c.delta}%)`
      ),
    ];
    drawSection(`Footprint Changes Since Last Snapshot (${diffLines.length})`);
    if (diffLines.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.8);
      doc.setTextColor(115, 110, 102);
      doc.text('No footprint differences detected against the selected prior snapshot.', marginX, cursorY);
      cursorY += 16;
    } else {
      for (const dl of diffLines) {
        const wrapped: string[] = doc.splitTextToSize(dl, maxWidth - 16);
        const boxH = wrapped.length * 10.5 + 8;
        ensureSpace(boxH + 4, 'Footprint Changes Since Last Snapshot');
        doc.setFillColor(246, 243, 238);
        doc.setDrawColor(218, 214, 206);
        doc.setLineWidth(0.5);
        doc.roundedRect(marginX, cursorY - 8, maxWidth, boxH, 3, 3, 'FD');
        doc.setFont('courier', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(45, 42, 39);
        doc.text(wrapped, marginX + 8, cursorY + 2);
        cursorY += boxH + 4;
      }
      cursorY += 6;
    }
  }

  if (!selectedCandidate && bundle.queriesExecuted.length > 0) {
    drawSection(`Queries Executed (${bundle.queriesExecuted.length})`);
    doc.setFont('courier', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(65, 62, 57);
    for (const q of bundle.queriesExecuted) {
      const wrapped: string[] = doc.splitTextToSize(`• ${q}`, maxWidth);
      ensureSpace(wrapped.length * 12 + 4);
      doc.text(wrapped, marginX, cursorY);
      cursorY += wrapped.length * 12 + 2;
    }
    cursorY += 8;
  }

  // Clean Evidence Table (excludes hidden/noisy URLs)
  const rawEvidenceRows = selectedCandidate
    ? selectedCandidate.sources
        .filter((s) => !hiddenSet.has(normalizeSourceUrlKey(s.url)))
        .map((s) => ({
          title: s.title,
          domain: s.domain,
          category: classifySourceCategory(s.url, s.domain),
          url: s.url,
          snippet: s.snippet,
        }))
    : bundle.hits
        .filter((h) => !hiddenSet.has(normalizeSourceUrlKey(h.url)))
        .map((h) => ({
          title: h.title,
          domain: h.domain,
          category: classifySourceCategory(h.url, h.domain),
          url: h.url,
          snippet: h.snippet,
        }));

  drawSection(
    selectedCandidate
      ? `Evidence Table · Candidate Sources (${rawEvidenceRows.length})`
      : `Evidence Table · Matched Sources (${rawEvidenceRows.length})`
  );

  if (rawEvidenceRows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(115, 110, 102);
    doc.text('No visible evidence records to include (all items filtered or empty).', marginX, cursorY);
    cursorY += 18;
  } else {
    const colIdxW = 22;
    const colDomW = 104;
    const colCatW = 86;
    const colMainW = maxWidth - colIdxW - colDomW - colCatW;

    const drawEvidenceHeader = () => {
      doc.setFillColor(232, 228, 220);
      doc.rect(marginX, cursorY - 9, maxWidth, 18, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(7.4);
      doc.setTextColor(45, 42, 39);
      doc.text('#', marginX + 5, cursorY + 3);
      doc.text('SOURCE / URL', marginX + colIdxW + 4, cursorY + 3);
      doc.text('DOMAIN', marginX + colIdxW + colMainW + 4, cursorY + 3);
      doc.text('CATEGORY', marginX + colIdxW + colMainW + colDomW + 4, cursorY + 3);
      cursorY += 15;
    };

    ensureSpace(32, 'Section 2 · Evidence Table');
    drawEvidenceHeader();

    rawEvidenceRows.forEach((row, idx) => {
      const titleLines: string[] = doc.splitTextToSize(row.title.slice(0, 120), colMainW - 8);
      const urlLines: string[] = doc.splitTextToSize(row.url.slice(0, 110), colMainW - 8);
      const rowH = Math.max(24, titleLines.length * 9.5 + urlLines.length * 8 + 9);
      if (cursorY + rowH > pageHeight - 54) {
        doc.addPage();
        drawHeader('Section 2 · Evidence Table (Continued)');
        drawEvidenceHeader();
      }
      if (idx % 2 === 1) {
        doc.setFillColor(249, 248, 245);
        doc.rect(marginX, cursorY - 6, maxWidth, rowH, 'F');
      }
      doc.setDrawColor(225, 221, 214);
      doc.setLineWidth(0.35);
      doc.line(marginX, cursorY + rowH - 6, pageWidth - marginX, cursorY + rowH - 6);

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(92, 87, 80);
      doc.text(String(idx + 1), marginX + 5, cursorY + 4);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(26, 25, 23);
      doc.text(titleLines, marginX + colIdxW + 4, cursorY + 4);

      doc.setFont('courier', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(115, 110, 102);
      doc.text(urlLines, marginX + colIdxW + 4, cursorY + 4 + titleLines.length * 9.5);

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(45, 42, 39);
      doc.text(row.domain.slice(0, 22), marginX + colIdxW + colMainW + 4, cursorY + 4);

      doc.setTextColor(154, 78, 52);
      doc.text(row.category.slice(0, 17), marginX + colIdxW + colMainW + colDomW + 4, cursorY + 4);

      cursorY += rowH;
    });
    cursorY += 8;
  }

  // Page footers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(220, 216, 208);
    doc.setLineWidth(0.5);
    doc.line(marginX, pageHeight - 36, pageWidth - marginX, pageHeight - 36);
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(120, 116, 108);
    doc.text(
      `Person Trace Subject Dossier · Open-source research & educational use only (non-FCRA)`,
      marginX,
      pageHeight - 21
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX - 54, pageHeight - 21);
  }

  return doc;
}

/**
 * Generates and downloads a Person Trace Subject Dossier PDF via jsPDF.
 * Attempts to embed the resolved portrait via the SSRF-safe /api/avatar-proxy endpoint.
 */
export async function exportPersonTracePdf(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile,
  snapshotDiff?: SnapshotDiff,
  options?: DossierExportOptions
): Promise<string> {
  const remoteAvatar =
    options?.avatarDataUrl ||
    bundle.seed.profilePhotoDataUrl ||
    selectedCandidate?.avatarUrl ||
    bundle.avatarUrl ||
    null;
  const [resolvedDataUrl, capturedTimeline, capturedGraph] = await Promise.all([
    fetchAvatarAsDataUrl(remoteAvatar),
    options?.timelineChartDataUrl !== undefined
      ? Promise.resolve(options.timelineChartDataUrl)
      : captureSvgElementAsPngDataUrl('[data-testid="chronology-timeline-chart"] svg'),
    options?.graphChartDataUrl !== undefined
      ? Promise.resolve(options.graphChartDataUrl)
      : captureSvgElementAsPngDataUrl('[data-testid="entity-graph-chart"] svg'),
  ]);
  const doc = createPersonTracePdfDoc(bundle, selectedCandidate, snapshotDiff, {
    ...options,
    avatarDataUrl: resolvedDataUrl,
    timelineChartDataUrl: capturedTimeline,
    graphChartDataUrl: capturedGraph,
  });
  const filename = `person_trace_${buildDossierSlug(bundle, selectedCandidate)}_dossier.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Generates and downloads a Person Trace Subject Dossier ZIP archive via JSZip
 * containing dossier.pdf, dossier.md, dossier.json, optional notes.txt, and portrait image.
 */
export async function exportPersonTraceZip(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile,
  snapshotDiff?: SnapshotDiff,
  options?: DossierExportOptions
): Promise<string> {
  const zip = new JSZip();
  const slug = buildDossierSlug(bundle, selectedCandidate);
  const remoteAvatar =
    options?.avatarDataUrl ||
    bundle.seed.profilePhotoDataUrl ||
    selectedCandidate?.avatarUrl ||
    bundle.avatarUrl ||
    null;
  const [resolvedDataUrl, capturedTimeline, capturedGraph] = await Promise.all([
    fetchAvatarAsDataUrl(remoteAvatar),
    options?.timelineChartDataUrl !== undefined
      ? Promise.resolve(options.timelineChartDataUrl)
      : captureSvgElementAsPngDataUrl('[data-testid="chronology-timeline-chart"] svg'),
    options?.graphChartDataUrl !== undefined
      ? Promise.resolve(options.graphChartDataUrl)
      : captureSvgElementAsPngDataUrl('[data-testid="entity-graph-chart"] svg'),
  ]);
  const doc = createPersonTracePdfDoc(bundle, selectedCandidate, snapshotDiff, {
    ...options,
    avatarDataUrl: resolvedDataUrl,
    timelineChartDataUrl: capturedTimeline,
    graphChartDataUrl: capturedGraph,
  });
  const pdfBuffer = doc.output('arraybuffer');

  zip.file('dossier.pdf', pdfBuffer);
  const baseMd = buildPersonDossierMarkdown(bundle, selectedCandidate, snapshotDiff);
  const cleanNotes = (options?.investigatorNotes || '').trim();
  zip.file(
    'dossier.md',
    cleanNotes ? `${baseMd}\n\n## Investigator Notes\n\n${cleanNotes}\n` : baseMd
  );
  if (cleanNotes) {
    zip.file('notes.txt', `${cleanNotes}\n`);
  }
  zip.file(
    'dossier.json',
    JSON.stringify(
      {
        ...bundle,
        selectedCandidate: selectedCandidate || null,
        snapshotDiff: snapshotDiff || null,
        investigatorNotes: cleanNotes || null,
        hiddenUrls: options?.hiddenUrls || [],
        seed: {
          ...bundle.seed,
          profilePhotoDataUrl: bundle.seed.profilePhotoDataUrl ? '[included separately]' : null,
        },
        disclaimer:
          'Person Trace is for open-source research and educational use only (not an FCRA consumer reporting or hiring/screening tool).',
      },
      null,
      2
    )
  );

  if (resolvedDataUrl && resolvedDataUrl.startsWith('data:image/')) {
    const match = resolvedDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (match) {
      const ext = match[1].includes('png')
        ? 'png'
        : match[1].includes('webp')
          ? 'webp'
          : 'jpg';
      zip.file(`subject_portrait.${ext}`, match[2], { base64: true });
    }
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const filename = `person_trace_${slug}_dossier.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
