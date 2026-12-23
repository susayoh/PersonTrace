import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type {
  CandidateProfile,
  PersonTraceResultBundle,
  SnapshotDiff,
} from '../types/persontrace';
import { buildPersonDossierMarkdown } from './searchHelpers';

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
  snapshotDiff?: SnapshotDiff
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

  // Seed / Candidate Identity card + optional profile photo
  const photoData = bundle.seed.profilePhotoDataUrl;
  const hasEmbedPhoto = Boolean(photoData && photoData.startsWith('data:image/'));
  const identityLines = selectedCandidate
    ? [
        `Candidate: ${selectedCandidate.label}`,
        `Confidence: ${selectedCandidate.confidence}% (${selectedCandidate.sources.length} verified sources)`,
        `Roles: ${selectedCandidate.roles.join(', ') || '—'}`,
        `Locations: ${selectedCandidate.locations.join(', ') || '—'}`,
        `Usernames: ${selectedCandidate.usernames.join(', ') || '—'}`,
      ]
    : [
        `Full Name: ${bundle.seed.fullName || '—'}`,
        `Alias / Username: ${bundle.seed.alias || '—'}`,
        `Email: ${bundle.seed.email || '—'}`,
        `Domain: ${bundle.seed.domain || '—'}`,
        bundle.dHashStatus.hasPhoto
          ? `dHash (64-bit): ${bundle.dHashStatus.dHashHex || 'n/a'}  |  Local Cache: ${bundle.dHashStatus.localCacheHit ? `HIT (dist ${bundle.dHashStatus.localHammingDistance ?? 0})` : 'MISS'}  |  Server Cache: ${bundle.dHashStatus.serverCacheHit ? `HIT (dist ${bundle.dHashStatus.serverHammingDistance ?? 0})` : 'MISS'}`
          : 'Profile Photo: None uploaded',
      ];
  const cardH = Math.max(hasEmbedPhoto ? 104 : 84, identityLines.length * 15 + 22);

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
  }

  doc.setFont('courier', 'normal');
  doc.setFontSize(8.4);
  doc.setTextColor(40, 38, 35);
  let lineY = cursorY + 20;
  for (const s of identityLines) {
    const wrapped: string[] = doc.splitTextToSize(s, maxWidth - (textX - marginX) - 10);
    doc.text(wrapped[0] || s, textX, lineY);
    lineY += 15;
  }
  cursorY += cardH + 18;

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
    selectedCandidate?.summary || bundle.summary || 'No summary generated.',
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

  // Verified Identifier Pivots section
  if (bundle.pivots) {
    const foundUsers = bundle.pivots.usernames.filter((u) => u.status === 'found');
    const hasEmailPivot = Boolean(bundle.pivots.email);
    const hasDomainPivot = Boolean(bundle.pivots.domain);
    if (foundUsers.length > 0 || hasEmailPivot || hasDomainPivot) {
      drawSection('Verified Identifier Pivots');
      const pivotLines: string[] = [];
      for (const u of foundUsers) {
        pivotLines.push(
          `[${u.platform}] @${u.handle}  |  ${u.url}${u.createdAt ? `  |  Created ${u.createdAt.slice(0, 10)}` : ''}`
        );
      }
      if (bundle.pivots.email) {
        const e = bundle.pivots.email;
        pivotLines.push(
          `[Email] ${e.email}  |  Gravatar: ${e.gravatarFound ? 'FOUND' : 'NONE'}  |  Provider: ${e.providerHint || 'Unknown'}${e.disposableLikely ? '  |  DISPOSABLE LIKELY' : ''}`
        );
      }
      if (bundle.pivots.domain) {
        const d = bundle.pivots.domain;
        pivotLines.push(
          `[Domain] ${d.domain}${d.rdapCreatedAt ? `  |  Registered ${d.rdapCreatedAt.slice(0, 10)}` : ''}${d.rdapRegistrar ? `  |  Registrar: ${d.rdapRegistrar}` : ''}${d.resolvedIps.length > 0 ? `  |  IPs: ${d.resolvedIps.slice(0, 3).join(', ')}` : ''}`
        );
      }
      for (const pl of pivotLines) {
        const wrapped: string[] = doc.splitTextToSize(pl, maxWidth - 16);
        const boxH = wrapped.length * 10.5 + 9;
        ensureSpace(boxH + 4, 'Verified Identifier Pivots');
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

  // Sources / Hits list
  if (selectedCandidate) {
    drawSection(`Verified Candidate Sources (${selectedCandidate.sources.length})`);
    if (selectedCandidate.sources.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9);
      doc.setTextColor(115, 110, 102);
      doc.text('No verified sources linked to this candidate.', marginX, cursorY);
      cursorY += 18;
    } else {
      selectedCandidate.sources.forEach((src, idx) => {
        const titleLines: string[] = doc.splitTextToSize(`${idx + 1}. ${src.title}`, maxWidth - 20);
        const urlLines: string[] = doc.splitTextToSize(src.url, maxWidth - 20);
        const snippetLines: string[] = src.snippet
          ? doc.splitTextToSize(src.snippet.slice(0, 280), maxWidth - 20)
          : [];
        const boxH =
          22 + titleLines.length * 11.5 + urlLines.length * 10 + snippetLines.length * 10.5 + 8;
        ensureSpace(boxH + 8, 'Section 2 · Verified Candidate Sources');

        doc.setFillColor(249, 248, 245);
        doc.setDrawColor(220, 215, 206);
        doc.setLineWidth(0.6);
        doc.roundedRect(marginX, cursorY, maxWidth, boxH, 3, 3, 'FD');

        doc.setFont('courier', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(180, 88, 58);
        doc.text(
          `${src.domain.toUpperCase()}  ·  VERIFIED FOR CANDIDATE`,
          marginX + 10,
          cursorY + 13
        );

        let y = cursorY + 26;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.setTextColor(26, 25, 23);
        doc.text(titleLines, marginX + 10, y);
        y += titleLines.length * 11.5;

        doc.setFont('courier', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(92, 87, 80);
        doc.text(urlLines, marginX + 10, y);
        y += urlLines.length * 10 + 2;

        if (snippetLines.length > 0) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8.4);
          doc.setTextColor(58, 55, 50);
          doc.text(snippetLines, marginX + 10, y);
        }
        cursorY += boxH + 7;
      });
    }
  } else {
    drawSection(`Matched URLs & Search Hits (${bundle.hits.length})`);
    if (bundle.hits.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9);
      doc.setTextColor(115, 110, 102);
      doc.text('No search or grounding hits were recorded in this run.', marginX, cursorY);
      cursorY += 18;
    } else {
      bundle.hits.forEach((hit, idx) => {
        const titleLines: string[] = doc.splitTextToSize(`${idx + 1}. ${hit.title}`, maxWidth - 20);
        const urlLines: string[] = doc.splitTextToSize(hit.url, maxWidth - 20);
        const snippetLines: string[] = hit.snippet
          ? doc.splitTextToSize(hit.snippet.slice(0, 280), maxWidth - 20)
          : [];
        const boxH =
          22 + titleLines.length * 11.5 + urlLines.length * 10 + snippetLines.length * 10.5 + 8;
        ensureSpace(boxH + 8, 'Section 2 · Matched URLs & Raw Hits');

        doc.setFillColor(249, 248, 245);
        doc.setDrawColor(220, 215, 206);
        doc.setLineWidth(0.6);
        doc.roundedRect(marginX, cursorY, maxWidth, boxH, 3, 3, 'FD');

        doc.setFont('courier', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(180, 88, 58);
        doc.text(
          `${hit.platform.toUpperCase()}  ·  ${hit.domain}  ·  ${hit.engine}${hit.isGrounded ? '  ·  GROUNDED' : ''}`,
          marginX + 10,
          cursorY + 13
        );

        let y = cursorY + 26;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.setTextColor(26, 25, 23);
        doc.text(titleLines, marginX + 10, y);
        y += titleLines.length * 11.5;

        doc.setFont('courier', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(92, 87, 80);
        doc.text(urlLines, marginX + 10, y);
        y += urlLines.length * 10 + 2;

        if (snippetLines.length > 0) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8.4);
          doc.setTextColor(58, 55, 50);
          doc.text(snippetLines, marginX + 10, y);
        }
        cursorY += boxH + 7;
      });
    }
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
 * When selectedCandidate is provided, focuses the dossier on that candidate.
 */
export function exportPersonTracePdf(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile,
  snapshotDiff?: SnapshotDiff
): string {
  const doc = createPersonTracePdfDoc(bundle, selectedCandidate, snapshotDiff);
  const filename = `person_trace_${buildDossierSlug(bundle, selectedCandidate)}_dossier.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Generates and downloads a Person Trace Subject Dossier ZIP archive via JSZip
 * containing dossier.pdf, dossier.md, dossier.json, and optional profile photo.
 */
export async function exportPersonTraceZip(
  bundle: PersonTraceResultBundle,
  selectedCandidate?: CandidateProfile,
  snapshotDiff?: SnapshotDiff
): Promise<string> {
  const zip = new JSZip();
  const slug = buildDossierSlug(bundle, selectedCandidate);
  const doc = createPersonTracePdfDoc(bundle, selectedCandidate, snapshotDiff);
  const pdfBuffer = doc.output('arraybuffer');

  zip.file('dossier.pdf', pdfBuffer);
  zip.file('dossier.md', buildPersonDossierMarkdown(bundle, selectedCandidate, snapshotDiff));
  zip.file(
    'dossier.json',
    JSON.stringify(
      {
        ...bundle,
        selectedCandidate: selectedCandidate || null,
        snapshotDiff: snapshotDiff || null,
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

  const photoDataUrl = bundle.seed.profilePhotoDataUrl;
  if (photoDataUrl && photoDataUrl.startsWith('data:image/')) {
    const match = photoDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (match) {
      const ext = match[1].includes('png')
        ? 'png'
        : match[1].includes('webp')
          ? 'webp'
          : 'jpg';
      zip.file(`profile_photo.${ext}`, match[2], { base64: true });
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
