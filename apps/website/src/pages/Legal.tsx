import { Link } from 'react-router-dom';
import LegalLayout, { CONTACT_EMAIL, OWNER_NAME } from '../components/LegalLayout';

// Legal pages for the hybrid product: this public website, the Faculty
// Portal (faculty preparation + returned results), and the offline lab
// software (teacher PC + student kiosks). There is no online student mode.

export function Privacy() {
  return (
    <LegalLayout title="Privacy Policy">
      <h2>Who we are</h2>
      <p>Proctify is operated by {OWNER_NAME} (“we”, “us”). Proctify has three
        parts: this public website (product information, downloads, setup and
        support), the Faculty Portal where faculty prepare exams and review
        returned results, and the lab software (Proctify Teacher and Student
        Kiosk) that runs examinations offline on a college lab network. There
        is no online student exam mode and no student account on this website.
        Contact for privacy matters: {CONTACT_EMAIL}.</p>

      <h2>Where exam data lives</h2>
      <ul>
        <li><strong>Faculty Portal</strong> — faculty accounts, classes/sections,
          student lists entered by faculty, question banks, exam drafts,
          published exam packages and results packages returned from labs.</li>
        <li><strong>Lab teacher PC</strong> — the pulled exam package and
          everything created during the exam: answers, timings, integrity
          flags and computed results. Live exam data is created and stored
          locally in the lab, then sent back to the Faculty Portal as a
          results package when the teacher PC next syncs.</li>
        <li><strong>Student PCs</strong> — locked kiosks that hold no answer key
          and keep no exam data after faculty close them.</li>
      </ul>
      <p>The college/institution running an exam is responsible for the student
        data it enters and for its lawful basis to process it. We process
        Faculty Portal data to provide the service to that institution and its
        faculty.</p>

      <h2>What this website collects</h2>
      <p>If you email us or use the contact form (which opens your own mail
        app), we receive your name, email address and message, and use them
        only to reply. Our hosting provider processes standard technical data
        such as IP address, browser type and request timestamps for security
        and reliability. Optional privacy-friendly analytics is off unless the operator enables it and you allow optional analytics in Cookie settings; if enabled, this page and the Cookie Policy will name the provider. We do not sell
        personal data, and this website contains no advertising or third-party
        tracking cookies.</p>

      <h2>Cookies and local storage</h2>
      <p>This website uses only essential local storage, such as remembering
        your cookie-notice choice. The Faculty Portal uses essential storage
        to keep faculty signed in. See the <Link to="/cookies">Cookie Policy</Link>.</p>

      <h2>Service providers</h2>
      <ul>
        <li><strong>Cloudflare</strong> — website hosting and content delivery.</li>
        <li><strong>Release hosting</strong> — installer downloads and
          auto-update delivery for the lab software.</li>
        <li><strong>Faculty Portal hosting and database</strong> — provided by
          the operator’s cloud providers for faculty accounts, preparation
          data, published packages and returned results.</li>
      </ul>

      <h2>Your rights</h2>
      <p>Consistent with India’s Digital Personal Data Protection Act, 2023,
        you may request access to, correction of, or deletion of personal data
        you sent us, via {CONTACT_EMAIL}. For exam data, contact the
        faculty/institution that ran the exam, who control that data; we will
        support them in fulfilling requests concerning Faculty Portal data.</p>

      <h2>Students and minors</h2>
      <p>Proctify is provided to colleges and faculty for their students. The
        institution is responsible for having a lawful basis to run exams and
        any lab monitoring for its students, and for informing students before
        the exam, including obtaining guardian consent for minors where
        required.</p>

      <h2>Security</h2>
      <p>Faculty Portal access is account-based with subject-level permissions.
        Answer keys are never sent to student devices and scoring happens on
        the lab teacher PC. No system is perfectly secure; report security
        concerns to {CONTACT_EMAIL}.</p>

      <h2>Changes</h2>
      <p>We will update this policy when the website, Faculty Portal or lab
        software changes, and revise the version and date at the top of this
        page.</p>
    </LegalLayout>
  );
}

export function Terms() {
  return (
    <LegalLayout title="Terms of Service">
      <h2>The service</h2>
      <p>Proctify, operated by {OWNER_NAME}, provides: this website with
        product information, downloads, setup guidance and support; the Faculty
        Portal for faculty to prepare exams, publish exam packages and review
        returned results; and downloadable lab software for running
        examinations offline on a college network. There is no online student
        exam mode. By using the Faculty Portal, downloading the software, or
        using this website, you agree to these terms.</p>

      <h2>Institution and faculty responsibilities</h2>
      <ul>
        <li>Keep faculty accounts and credentials secure; you are responsible
          for activity under your accounts and on your lab systems.</li>
        <li>Only enter questions, student lists and other content you have the
          right to use, and keep student data accurate and minimal.</li>
        <li>Pull published packages and verify readiness before exam time;
          plan exams with a fallback (a practice run and printed backup), as
          with any examination system.</li>
        <li>Inform students before an exam about monitoring (kiosk lockdown,
          integrity flags, any lab cameras) and obtain any consent your
          institution requires.</li>
        <li>Review flagged attempts fairly; integrity flags are evidence for
          human judgement, and the institution — not Proctify — decides any
          academic-integrity outcome.</li>
        <li>Back up lab teacher PC data and test restores; live exam records
          are stored on your systems until results sync back.</li>
      </ul>

      <h2>Student conduct</h2>
      <p>Students must write exams honestly, as themselves, in the lab, on
        their assigned PC, without unauthorised help, materials, devices or
        software, and must follow their institution’s exam rules. Attempting to
        bypass the student kiosk, impersonate another student, or access other
        students’ data is prohibited (see{' '}
        <Link to="/acceptable-use">Acceptable Use</Link>).</p>

      <h2>Availability</h2>
      <p>Downloads, updates and the Faculty Portal carry no licence fee for educational use and are provided as available. The first public installer release may still be pending; asking support about availability does not require an invitation or payment. Features may change between releases.
        The lab exam itself runs offline once a package is pulled, so a
        network outage does not interrupt an exam in progress; package pulls
        and results sync simply wait for connectivity.</p>

      <h2>No warranty; liability</h2>
      <p>The website, Faculty Portal and software are provided “as is”, without
        warranties of any kind. To the maximum extent permitted by law,{' '}
        {OWNER_NAME} is not liable for indirect or consequential loss, lost
        data, or exam outcomes arising from use of Proctify. Nothing in these
        terms limits liability that cannot be limited by law.</p>

      <h2>Changes to these terms</h2>
      <p>We may update these terms; the version and date at the top of this
        page will change, and material changes will be announced on this
        website.</p>

      <h2>Governing law</h2>
      <p>These terms are governed by the laws of India, and disputes are
        subject to the jurisdiction of the courts of India.</p>
    </LegalLayout>
  );
}

export function Cookies() {
  return (
    <LegalLayout title="Cookie Policy">
      <p>This website uses only essential browser local storage. There are no
        student accounts, no advertising and no third-party tracking cookies.
        The Faculty Portal (a separate application) uses essential storage to
        keep faculty signed in and remember preferences. Optional privacy-friendly analytics may be enabled by the operator on this public website only if configured and you allow optional analytics in Cookie settings. Rejecting optional analytics keeps it off. If enabled, this page and the Privacy Policy will name the provider.</p>
      <div className="table-wrap"><table className="legal-table">
        <thead>
          <tr><th>Name / key</th><th>Where</th><th>Purpose</th><th>Duration</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>proctify-cookie-consent</td><td>This website</td>
            <td>Remembers your accept, reject or custom cookie choice</td><td>Until cleared</td>
          </tr>
          <tr>
            <td>Interface preferences (local storage)</td><td>This website</td>
            <td>Remembers display preferences</td><td>Until cleared</td>
          </tr>
          <tr>
            <td>Faculty session storage</td><td>Faculty Portal</td>
            <td>Keeps faculty signed in securely</td><td>Session / until sign-out</td>
          </tr>
        </tbody>
      </table></div>
      <h2>Managing cookies</h2>
      <p>You can clear cookies and site data at any time in your browser
        settings; doing so only resets the notice, preferences and any Faculty
        Portal sign-in on that browser.</p>
    </LegalLayout>
  );
}

export function Licence() {
  return (
    <LegalLayout title="Software Licence">
      <h2>Proctify software</h2>
      <p>Proctify carries no licence fee for colleges and faculty for educational use: downloading and using the lab software (Proctify Teacher and Student Kiosk) and using the Faculty Portal for your institution’s examinations is permitted once a release is available. No invitation is required to ask about first-release availability. Proctify is not yet open source; until a licence file is published with the software, all other rights are reserved by {OWNER_NAME}, and redistribution, resale, or offering Proctify as a service to third parties requires prior written permission.</p>

      <h2>Third-party software</h2>
      <p>Proctify builds on open-source components, each under its own licence,
        including:</p>
      <div className="table-wrap"><table className="legal-table">
        <thead><tr><th>Component</th><th>Used for</th><th>Licence</th></tr></thead>
        <tbody>
          <tr><td>React, React Router, Vite</td><td>Web interfaces</td><td>MIT</td></tr>
          <tr><td>Electron</td><td>Lab teacher and student kiosk apps</td><td>MIT</td></tr>
          <tr><td>Node.js</td><td>Lab and portal runtimes</td><td>MIT</td></tr>
        </tbody>
      </table></div>
      <p>Full licence texts for bundled components are included with the
        software distributions.</p>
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
        <li>Use or distribute tools to bypass the student kiosk, seating
          assignment or integrity monitoring, or to extract questions or
          answer keys.</li>
        <li>Access, or attempt to access, another institution’s data, another
          faculty member’s subjects, another student’s attempt, or any data
          you are not authorised for.</li>
        <li>Share Faculty Portal credentials, or publish exam packages for
          exams you are not authorised to run.</li>
        <li>Upload or enter unlawful, infringing, or harmful content, or
          personal data you have no right to process.</li>
        <li>Disrupt this website, the Faculty Portal, package/result sync or
          download/update delivery, or send spam through the contact address.</li>
      </ul>
      <h2>Enforcement</h2>
      <p>Violations may lead to exam invalidation by the institution, account
        suspension, and referral to the institution. Integrity flags are
        reviewed by humans; the institution decides outcomes.</p>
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
      <p>Proctify is hybrid: preparation data and returned results live in the
        Faculty Portal, while live exam data is created on the lab teacher PC
        and syncs back as a results package. Student PCs retain no exam data.</p>
      <div className="table-wrap"><table className="legal-table">
        <thead><tr><th>Data</th><th>Where</th><th>Kept for</th></tr></thead>
        <tbody>
          <tr>
            <td>Faculty accounts, classes, question banks, drafts</td>
            <td>Faculty Portal</td>
            <td>Until faculty/institution delete them or the account is closed.</td>
          </tr>
          <tr>
            <td>Published exam packages</td>
            <td>Faculty Portal; pulled copy on lab teacher PC</td>
            <td>With the exam record; lab copies follow college policy after results are final.</td>
          </tr>
          <tr>
            <td>Live answers, timings, integrity flags</td>
            <td>Lab teacher PC during the exam</td>
            <td>Sent back in the results package; local retention is the college’s policy.</td>
          </tr>
          <tr>
            <td>Results, item analysis, certificates</td>
            <td>Faculty Portal and lab exports</td>
            <td>Until the institution deletes them; exports are college-controlled.</td>
          </tr>
          <tr>
            <td>Lab camera data (if a college enables it)</td>
            <td>College systems</td>
            <td>College policy; shorter is recommended once results are final.</td>
          </tr>
          <tr>
            <td>Backups (portal and lab)</td>
            <td>Operator / college controlled</td>
            <td>Rotated on each owner’s backup schedule.</td>
          </tr>
          <tr>
            <td>Emails sent to us</td>
            <td>Support mailbox</td>
            <td>As long as needed to reply/support; deletion on request.</td>
          </tr>
          <tr>
            <td>Website hosting/security logs</td>
            <td>Hosting provider</td>
            <td>Provider-defined, short; no exam data.</td>
          </tr>
        </tbody>
      </table></div>
      <h2>Deletion</h2>
      <p>Students should ask the faculty/institution that ran their exam about
        attempt and result data. Faculty can delete preparation data in the
        Faculty Portal, and institutions can request account/data deletion via{' '}
        {CONTACT_EMAIL}. For emails you sent us, request deletion via the same
        address.</p>
    </LegalLayout>
  );
}
