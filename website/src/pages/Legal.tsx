import LegalLayout, { CONTACT_EMAIL, OWNER_NAME } from '../components/LegalLayout';

// Legal pages for the download-only website + offline LAN software.
// There is no online exam service, no website account, and no cloud
// collection of exam data: LAN exam data stays on college systems.

export function Privacy() {
  return (
    <LegalLayout title="Privacy Policy">
      <h2>Who we are</h2>
      <p>Proctify is operated by {OWNER_NAME} (“we”, “us”). This website provides
        information about, and downloads of, downloadable software for offline
        examinations on a college lab network (LAN version). There is no online
        exam service and no account on this website. Contact for privacy
        matters: {CONTACT_EMAIL}.</p>

      <h2>Exam data stays in the college</h2>
      <p>The LAN software runs entirely on the college’s own network. Student
        records, questions, answers, scores, integrity flags and any lab-camera
        data are stored only on the college’s lab server, under the college’s
        control and retention policy. They are not sent to us or to any cloud
        service, unless the college itself chooses to share them (for example,
        when asking for support).</p>

      <h2>What this website collects</h2>
      <p>If you email us or use the contact form (which opens your own mail app),
        we receive your name, email address and message, and use them only to
        reply. Our hosting provider processes standard technical data such as IP
        address, browser type and request timestamps for security and
        reliability. Optional privacy-friendly, cookieless analytics may be
        enabled by the operator; it is disabled by default and, if enabled, this
        page and the Cookie Policy must name the provider before launch.</p>
      <p>We do not sell personal data, and this website contains no advertising
        or third-party tracking cookies.</p>

      <h2>Cookies and local storage</h2>
      <p>We use only essential local storage, such as remembering your
        cookie-notice choice. See the <a href="/cookies">Cookie Policy</a>.</p>

      <h2>Service providers</h2>
      <ul>
        <li><strong>Cloudflare</strong> — website hosting and content delivery.</li>
        <li><strong>GitHub</strong> — source code, release downloads and
          auto-update delivery for the LAN software.</li>
      </ul>

      <h2>Your rights</h2>
      <p>Consistent with India’s Digital Personal Data Protection Act, 2023, you
        may request access to, correction of, or deletion of personal data you
        sent us, via {CONTACT_EMAIL}. For exam data held by a college on its lab
        server, contact that college/faculty, who control that data.</p>

      <h2>Students and minors</h2>
      <p>Proctify is provided to colleges and faculty for their students. The
        institution is responsible for having a lawful basis to run exams and
        any lab monitoring for its students, and for informing students before
        the exam, including obtaining guardian consent for minors where required.</p>

      <h2>Security</h2>
      <p>Answer keys are never sent to student devices and scoring happens on the
        lab server. No system is perfectly secure; report security concerns to{' '}
        {CONTACT_EMAIL}.</p>

      <h2>Changes</h2>
      <p>We will update this policy when the website or software changes, and
        revise the version and date at the top of this page.</p>
    </LegalLayout>
  );
}

export function Terms() {
  return (
    <LegalLayout title="Terms of Service">
      <h2>The software</h2>
      <p>Proctify, operated by {OWNER_NAME}, provides downloadable software for
        offline lab examinations on a college network, and this website with
        downloads and setup information. There is no online exam service. By
        downloading or using the software you agree to these terms.</p>

      <h2>Institution and faculty responsibilities</h2>
      <ul>
        <li>Keep admin/faculty credentials secure; you are responsible for
          activity on your lab server.</li>
        <li>Only use questions, student lists and other content you have the
          right to use.</li>
        <li>Inform students before an exam about monitoring (kiosk lockdown,
          integrity flags, any lab cameras) and obtain any consent your
          institution requires.</li>
        <li>Review flagged attempts fairly; integrity flags are evidence for
          human judgement, and the institution — not Proctify — decides any
          academic-integrity outcome.</li>
        <li>Back up your lab server data and test restores; exam records are
          stored only on your systems.</li>
      </ul>

      <h2>Student conduct</h2>
      <p>Students must write exams honestly, as themselves, without unauthorised
        help, materials, devices or software, and must follow their
        institution’s exam rules. Attempting to bypass the student kiosk,
        impersonate another student, or access other students’ data is
        prohibited (see <a href="/acceptable-use">Acceptable Use</a>).</p>

      <h2>Availability</h2>
      <p>Downloads and updates are provided free for educational use, as
        available. Features may change between releases, and exams should be
        planned with a fallback (for example, a practice run and printed
        backup) as with any examination system.</p>

      <h2>No warranty; liability</h2>
      <p>The website and software are provided “as is”, without warranties of
        any kind. To the maximum extent permitted by law, {OWNER_NAME} is not
        liable for indirect or consequential loss, lost data, or exam outcomes
        arising from use of the software. Nothing in these terms limits
        liability that cannot be limited by law.</p>

      <h2>Changes to these terms</h2>
      <p>We may update these terms; the version and date at the top of this page
        will change, and material changes will be announced on this website.</p>

      <h2>Governing law</h2>
      <p>These terms are governed by the laws of India. Disputes are subject to
        the courts of [CITY / STATE — owner to set], India.</p>
    </LegalLayout>
  );
}

export function Cookies() {
  return (
    <LegalLayout title="Cookie Policy">
      <p>This website uses only essential browser local storage. There are no
        accounts, no advertising and no third-party tracking cookies. Optional
        privacy-friendly, cookieless analytics (e.g. Plausible/Umami) may be
        enabled by the operator on this public website only, and only if
        configured; it is disabled by default. If enabled, this page and the
        Privacy Policy must name the provider before launch.</p>
      <table className="legal-table">
        <thead>
          <tr><th>Name / key</th><th>Type</th><th>Purpose</th><th>Duration</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>examportal-cookie-consent</td><td>Essential</td>
            <td>Remembers that you accepted this notice</td><td>Until cleared</td>
          </tr>
          <tr>
            <td>Interface preferences (local storage)</td><td>Essential</td>
            <td>Remembers display preferences</td><td>Until cleared</td>
          </tr>
        </tbody>
      </table>
      <h2>Managing cookies</h2>
      <p>You can clear cookies and site data at any time in your browser
        settings; doing so only resets the notice and preferences above.</p>
    </LegalLayout>
  );
}

export function Licence() {
  return (
    <LegalLayout title="Software Licence">
      <h2>Proctify software</h2>
      <p>Proctify is intended to be released as open source so colleges can use
        it freely. The final open-source licence is <strong>to be chosen by the
        owner</strong> — the MIT Licence is recommended — and until a licence
        file is published in the repository, <strong>no open-source licence is
        granted</strong> and all rights are reserved by {OWNER_NAME}. Downloading
        the LAN software for evaluation by your college is permitted;
        redistribution terms will follow the licence once chosen.</p>
      <p>[OWNER ACTION: add the chosen licence (e.g. MIT) as a LICENSE file in
        the GitHub repository and update this page with its full text or a link.]</p>

      <h2>Third-party software</h2>
      <p>Proctify builds on open-source components, each under its own licence,
        including:</p>
      <table className="legal-table">
        <thead><tr><th>Component</th><th>Used for</th><th>Licence</th></tr></thead>
        <tbody>
          <tr><td>React, React Router, Vite</td><td>Web interface</td><td>MIT</td></tr>
          <tr><td>Electron</td><td>LAN server and student kiosk apps</td><td>MIT</td></tr>
          <tr><td>Node.js</td><td>LAN server runtime</td><td>MIT</td></tr>
          <tr><td>Frigate (optional, LAN CCTV)</td><td>Camera person/phone detection</td><td>MIT</td></tr>
        </tbody>
      </table>
      <p>Full licence texts for bundled components are included with the
        software distributions and in the source repositories.</p>
    </LegalLayout>
  );
}

export function AcceptableUse() {
  return (
    <LegalLayout title="Acceptable Use Policy">
      <p>You must not use Proctify to:</p>
      <ul>
        <li>Cheat, help others cheat, impersonate a student or faculty member,
          or submit work that is not your own.</li>
        <li>Use or distribute tools to bypass the LAN student kiosk or integrity
          monitoring, or to extract questions or answer keys.</li>
        <li>Access, or attempt to access, another institution’s lab server,
          another student’s attempt, or any data you are not authorised for.</li>
        <li>Upload or enter unlawful, infringing, or harmful content, or
          personal data you have no right to process.</li>
        <li>Disrupt this website or its download/update delivery, or send spam
          through the contact address.</li>
      </ul>
      <h2>Enforcement</h2>
      <p>Violations may lead to exam invalidation by the institution and referral
        to the institution. Integrity flags are reviewed by humans; the
        institution decides outcomes.</p>
      <h2>Security research</h2>
      <p>Good-faith security research is welcome. If you find a vulnerability,
        please report it privately to {CONTACT_EMAIL} with steps to reproduce,
        give us reasonable time to fix it before public disclosure, and do not
        access or modify other users’ data while testing. We will not pursue
        researchers who follow this policy.</p>
    </LegalLayout>
  );
}

export function DataRetention() {
  return (
    <LegalLayout title="Data Retention Policy">
      <p>Proctify is offline LAN software: exam data is stored only on the
        college’s lab server, never on this website or in a Proctify cloud.</p>
      <table className="legal-table">
        <thead><tr><th>Data</th><th>Kept for</th><th>Notes</th></tr></thead>
        <tbody>
          <tr>
            <td>Exam attempts, answers, results</td>
            <td>On college systems</td>
            <td>Retention is the college’s policy; faculty export/delete from the lab server.</td>
          </tr>
          <tr>
            <td>Integrity flags / exam events</td>
            <td>With the attempt, on college systems</td>
            <td>Deleted by the college when the attempt/exam is deleted.</td>
          </tr>
          <tr>
            <td>Lab camera data (optional CCTV)</td>
            <td>On college systems</td>
            <td>Retention is the college’s policy; shorter is recommended once results are final.</td>
          </tr>
          <tr>
            <td>Backups of the lab server</td>
            <td>College-controlled</td>
            <td>The college owns its backups and their rotation.</td>
          </tr>
          <tr>
            <td>Emails sent to us</td>
            <td>As long as needed to reply/support</td>
            <td>Ask via the contact email for deletion of messages you sent us.</td>
          </tr>
          <tr>
            <td>Website hosting/security logs</td>
            <td>Provider-defined, short</td>
            <td>Standard hosting logs; no exam data.</td>
          </tr>
        </tbody>
      </table>
      <h2>Deletion</h2>
      <p>Students should ask the faculty/institution that ran their exam to
        delete attempt data from the lab server. For emails you sent us, request
        deletion via {CONTACT_EMAIL}.</p>
    </LegalLayout>
  );
}
