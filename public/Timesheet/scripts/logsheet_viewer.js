let currentZoom = 1;
let currentRotation = 0;
let posX = 0,
    posY = 0; // 🟢 New variables for tracking movement
let logsheetFiles = [];
let currentFileIndex = -1;
let currentToken = '';

let isDragging = false;
let startX, startY;

// 1. Open Viewer & Fetch Files
async function openLogsheetViewer(passedPlate = '') {
    let plate = passedPlate;
    const selPlateEl = document.getElementById('selPlate');
    if (!plate && selPlateEl) {
        plate = selPlateEl.value.trim().toUpperCase();
    }

    const month = document.getElementById('selMonth').value;
    const year = document.getElementById('selYear').value;

    if (!plate) {
        customAlert('Please select a Plate Number first to view logsheets.', 'Notice');
        return;
    }

    // 🟢 3 possible candidate formats check (Old plate, New plate, Arrow format)
    let plateCandidates = [plate];
    let cleanP = plate;
    if (cleanP.includes('➔')) cleanP = cleanP.split('➔').pop().trim();
    else if (cleanP.includes('->')) cleanP = cleanP.split('->').pop().trim();

    try {
        currentToken = localStorage.getItem('timesheetToken');
        const logRes = await fetch(`/timesheet/api/vehicle-logs?plate=${encodeURIComponent(cleanP)}`, {
            headers: { Authorization: 'Bearer ' + currentToken },
        });
        const logData = await logRes.json();
        if (logData.success && logData.plateChanges && logData.plateChanges.length > 0) {
            logData.plateChanges.forEach((pl) => {
                let oP = (pl.old_plate_no || '').trim().toUpperCase();
                let nP = (pl.new_plate_no || '').trim().toUpperCase();
                if (oP && !plateCandidates.includes(oP)) plateCandidates.push(oP);
                if (nP && !plateCandidates.includes(nP)) plateCandidates.push(nP);
                let arrowFormat1 = `${oP} ➔ ${nP}`;
                let arrowFormat2 = `${oP} -> ${nP}`;
                if (!plateCandidates.includes(arrowFormat1)) plateCandidates.push(arrowFormat1);
                if (!plateCandidates.includes(arrowFormat2)) plateCandidates.push(arrowFormat2);
            });
        }
    } catch (e) {
        console.warn('Could not fetch plate logs for folder resolution', e);
    }
    if (!plateCandidates.includes(cleanP)) plateCandidates.push(cleanP);

    const inlineLogsheet = document.getElementById('inlineLogsheet');
    const title = document.getElementById('logsheetTitle');
    const sidebar = document.getElementById('logsheetFileList');
    const viewer = document.getElementById('logsheetViewerContainer');

    title.innerText = `Logsheets - ${plate} (${month} ${year})`;
    sidebar.innerHTML = '<div style="text-align:center; padding:20px;">Loading...</div>';
    viewer.innerHTML =
        '<div style="text-align:center; padding: 50px; color:#64748b;">Select a file from the list to view</div>';
    inlineLogsheet.style.display = 'flex';

    // 🟢 Enable 3-Column Layout dynamically
    document.body.classList.add('logsheet-open');

    // No need for padding hack anymore since it's inline
    const container = document.querySelector('.container');
    if (container) container.style.paddingRight = '15px';
    if (container) container.style.maxWidth = '100%';

    // initResizers(); // Removed modal left resizer since it's inline now

    // 🟢 Initialize Sidebar and Main Logsheet Resizers
    const sidebarResizer = document.getElementById('sidebarResizer');
    const mainResizer = document.getElementById('logsheetMainResizer');

    let isResizingSidebar = false;
    let isResizingMain = false;

    if (sidebarResizer) {
        sidebarResizer.onmousedown = () => {
            isResizingSidebar = true;
            sidebarResizer.classList.add('active');
        };
    }

    if (mainResizer) {
        mainResizer.onmousedown = (e) => {
            e.preventDefault();
            isResizingMain = true;
            mainResizer.classList.add('active');
            document.body.style.userSelect = 'none'; // Prevent text selection while dragging
        };
    }

    document.onmousemove = (e) => {
        if (isResizingSidebar) {
            let inlineRect = inlineLogsheet.getBoundingClientRect();
            let newWidth = e.clientX - inlineRect.left;
            if (newWidth > 150 && newWidth < 400) {
                sidebar.style.width = newWidth + 'px';
                sidebar.style.flex = 'none';
            }
        }
        if (isResizingMain) {
            // Calculate new width from the right side of the screen
            let newWidth = window.innerWidth - e.clientX - 15; // 15px is the container right padding
            if (newWidth > 350 && newWidth < window.innerWidth - 300) {
                inlineLogsheet.style.width = newWidth + 'px';
                inlineLogsheet.style.flex = 'none'; // Disable flex-grow so fixed width works
            }
        }
    };

    document.onmouseup = () => {
        if (isResizingSidebar) {
            isResizingSidebar = false;
            if (sidebarResizer) sidebarResizer.classList.remove('active');
        }
        if (isResizingMain) {
            isResizingMain = false;
            if (mainResizer) mainResizer.classList.remove('active');
            document.body.style.userSelect = 'auto';
        }
    };

    try {
        currentToken = localStorage.getItem('timesheetToken');
        const reqHeaders = {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + currentToken,
        };

        let foundData = null;
        for (let cand of plateCandidates) {
            try {
                const response = await fetch('/timesheet/api/logsheets/list', {
                    method: 'POST',
                    headers: reqHeaders,
                    body: JSON.stringify({ month, year, plate_no: cand }),
                });
                const data = await response.json();
                if (data.success && data.files && data.files.length > 0) {
                    foundData = data;
                    break;
                } else if (data.success && !foundData) {
                    foundData = data;
                }
            } catch (err) {}
        }

        const data = foundData || { success: false, message: 'No files found.' };

        if (!data.success) {
            sidebar.innerHTML = `<div style="color:#ef4444; font-weight:bold; padding:10px;">${data.message}</div>`;
            return;
        }

        if (data.files.length === 0) {
            sidebar.innerHTML = `<div style="padding:10px; color:#64748b; text-align:center;">No files found.</div>`;
            logsheetFiles = [];
            return;
        }

        // Sort files numerically (1, 2, 3...)
        logsheetFiles = data.files.sort((a, b) =>
            a.basename.localeCompare(b.basename, undefined, {
                numeric: true,
                sensitivity: 'base',
            }),
        );

        // --- NEW ADDITION: Update Title with Count & Empty Files Info ---
        const totalCount = logsheetFiles.length;
        const emptyFiles = logsheetFiles.filter((f) => f.size === 0);
        const emptyCount = emptyFiles.length;

        let updatedTitle = `Logsheets - ${plate} (${month} ${year}) <span style="font-size: 14px; margin-left: 10px; color: #475569;">| Count :: <span style="color: #0ea5e9; font-weight: bold;">${totalCount}</span></span>`;

        if (emptyCount > 0) {
            const emptyNames = emptyFiles.map((f) => f.basename).join('\n');
            updatedTitle += ` <span style="font-size: 14px; color: #475569;">| </span><span style="color: #ef4444; cursor: help; font-weight: bold; font-size: 14px;" title="Empty Files (0B):\n${emptyNames}">E :: ${emptyCount}</span>`;
        }

        title.innerHTML = updatedTitle;
        // ----------------------------------------------------------------

        renderFileList();

        // Auto-load first file
        if (logsheetFiles.length > 0) {
            selectFileIndex(0);
        }
    } catch (error) {
        sidebar.innerHTML = `<div style="color:#ef4444; font-weight:bold; padding:10px;">Connection failed.</div>`;
    }
}

// 2. Render Sidebar List (Updated with Checkboxes, File Size & 0B check, with Select All)
function renderFileList() {
    const sidebar = document.getElementById('logsheetFileList');
    sidebar.innerHTML = '';

    // 🟢 Select All Header ചേർക്കുന്നു
    if (logsheetFiles.length > 0) {
        const selectAllDiv = document.createElement('div');
        selectAllDiv.style.cssText =
            'padding: 8px 12px; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: bold; color: #334155; position: sticky; top: 0; z-index: 5;';
        selectAllDiv.innerHTML = `
      <input type="checkbox" id="selectAllLogsheets" style="cursor: pointer; width: 15px; height: 15px;" onchange="toggleSelectAllLogsheets(this.checked)" />
      <label for="selectAllLogsheets" style="cursor: pointer; margin: 0; user-select: none;">Select All</label>
    `;
        sidebar.appendChild(selectAllDiv);
    }

    logsheetFiles.forEach((file, index) => {
        const div = document.createElement('div');
        div.className = 'logsheet-file-item';
        div.id = `ls-file-${index}`;

        // 0B check
        if (file.size === 0) div.classList.add('empty-file');

        // Added inline styles to prevent word breaking and keep it in a single line
        div.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; overflow:hidden; width:100%;">
        <input type="checkbox" class="ls-checkbox" id="ls-check-${index}" onclick="event.stopPropagation(); updateSelectAllCheckboxState();" style="flex-shrink: 0; width: 15px; height: 15px; cursor: pointer; margin: 0;" />
        <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-grow: 1;" title="${file.basename}">${file.basename}</span>
      </div>
    `;

        div.onclick = () => selectFileIndex(index);
        // 🟢 Right-click context menu event
        div.oncontextmenu = (e) => {
            e.preventDefault();
            openContextMenuForFile(e, index);
        };
        sidebar.appendChild(div);
    });
}

// 🟢 NEW: Select All ഫംഗ്ഷൻ
function toggleSelectAllLogsheets(isChecked) {
    const checkboxes = document.querySelectorAll('.ls-checkbox');
    checkboxes.forEach((cb) => {
        cb.checked = isChecked;
    });
}

// 🟢 NEW: വ്യക്തിഗത ചെക്ക്ബോക്സുകൾ മാറുമ്പോൾ Select All ചെക്ക്ബോക്സ് സിങ്ക് ചെയ്യുന്നു
function updateSelectAllCheckboxState() {
    const selectAll = document.getElementById('selectAllLogsheets');
    if (!selectAll) return;
    const checkboxes = document.querySelectorAll('.ls-checkbox');
    const allChecked = Array.from(checkboxes).every((cb) => cb.checked);
    selectAll.checked = allChecked;
}

// 🟢 Helper to format file size
function formatBytes(bytes, decimals = 1) {
    if (!+bytes || bytes === 0) return '0 B';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

function selectFileIndex(index) {
    if (index < 0 || index >= logsheetFiles.length) return;
    currentFileIndex = index;

    // Highlight active
    document.querySelectorAll('.logsheet-file-item').forEach((el) => el.classList.remove('active'));
    const activeEl = document.getElementById(`ls-file-${index}`);
    if (activeEl) {
        activeEl.classList.add('active');
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    const file = logsheetFiles[index];
    loadViewerContent(file.filename, file.mime, currentToken);
}

function closeLogsheetViewer() {
    const inlineLogsheet = document.getElementById('inlineLogsheet');
    inlineLogsheet.style.display = 'none';
    inlineLogsheet.style.width = ''; // 🟢 Reset width
    inlineLogsheet.style.flex = '1'; // 🟢 Reset flex
    document.getElementById('logsheetViewerContainer').innerHTML = '';
    logsheetFiles = [];
    currentFileIndex = -1;

    // 🟢 Revert to Default 2-Column Layout
    document.body.classList.remove('logsheet-open');
    const container = document.querySelector('.container');
    if (container) container.style.maxWidth = '1620px';
}

// 🟢 3. Load Viewer Content (With rotation support)
function loadViewerContent(filePath, mimeType, token) {
    const viewer = document.getElementById('logsheetViewerContainer');
    viewer.innerHTML =
        '<div style="text-align:center; padding:20px; font-weight:bold; color:#8b5cf6;">Loading File...</div>';

    currentZoom = 1;
    currentRotation = 0;
    posX = 0;
    posY = 0;

    const activeToken = localStorage.getItem('timesheetToken');
    const reqHeaders = { Authorization: 'Bearer ' + activeToken };

    fetch(`/timesheet/api/logsheets/file?path=${encodeURIComponent(filePath)}`, {
        headers: reqHeaders,
    })
        .then((res) => {
            if (!res.ok) throw new Error('File fetch failed');
            return res.blob();
        })
        .then(async (blob) => {
            if (mimeType.includes('pdf')) {
                try {
                    const arrayBuffer = await blob.arrayBuffer();
                    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

                    viewer.innerHTML = `
            <div class="image-zoom-wrapper" id="imgWrapper" style="overflow: hidden;">
              <div id="zoomContent" style="display: flex; flex-direction: column; gap: 20px; align-items: center; transition: transform 0.1s ease-out; padding: 20px;">
              </div>
            </div>
            <div class="zoom-controls">
              <button class="zoom-btn" onclick="adjustZoom(-0.2)" title="Zoom Out">➖</button>
              <button class="zoom-btn" onclick="resetZoomRotate()" title="Reset">🔄</button>
              <button class="zoom-btn" onclick="adjustZoom(0.2)" title="Zoom In">➕</button>
              <button class="zoom-btn" onclick="rotateImage()" title="Rotate" style="color:#f59e0b;">⟳</button>
              <button class="zoom-btn" id="btnSaveRotation" onclick="saveCurrentRotation()" title="Save Rotation Permanently to File" disabled style="color:#10b981; font-weight:bold; margin-left: 4px; opacity: 0.4; cursor: not-allowed;">💾</button>
            </div>
          `;

                    const zoomContent = document.getElementById('zoomContent');

                    // Loop through all pages in the PDF
                    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
                        const page = await pdf.getPage(pageNum);
                        const viewport = page.getViewport({ scale: 1.5 });

                        const canvas = document.createElement('canvas');
                        canvas.width = viewport.width;
                        canvas.height = viewport.height;
                        canvas.style.maxWidth = '100%';
                        canvas.style.height = 'auto';
                        canvas.style.boxShadow = '0 4px 10px rgba(0,0,0,0.2)'; // Page separation shadow
                        canvas.style.backgroundColor = '#fff';

                        const ctx = canvas.getContext('2d');
                        await page.render({ canvasContext: ctx, viewport: viewport }).promise;

                        zoomContent.appendChild(canvas);
                    }

                    applyTransform();
                    attachMouseEvents();
                    updateSaveRotationBtnState(); // 🟢 Initial load-il save button inactive aakkan
                } catch (pdfErr) {
                    viewer.innerHTML = `<div style="color:#ef4444; font-weight:bold; padding:20px; text-align:center;">Failed to render PDF preview.</div>`;
                }
            } else {
                const fileURL = URL.createObjectURL(blob);
                viewer.innerHTML = `
          <div class="image-zoom-wrapper" id="imgWrapper" style="overflow: hidden;">
            <div id="zoomContent" style="display: flex; justify-content: center; align-items: center; transition: transform 0.1s ease-out;">
              <!-- 🟢 decoding="async" UI ബ്ലോക്ക് ആകാതെ ഇമേജ് വേഗത്തിൽ ലോഡ് ചെയ്യാൻ സഹായിക്കുന്നു. image-rendering ഒറിജിനൽ കോൺട്രാസ്റ്റ് നിലനിർത്തുന്നു -->
              <img src="${fileURL}" decoding="async" draggable="false" style="max-width: 100%; max-height: 100%; object-fit: contain; transition: transform 0.2s ease-out; image-rendering: -webkit-optimize-contrast;" alt="Logsheet" />
            </div>
          </div>
          <div class="zoom-controls">
            <button class="zoom-btn" onclick="adjustZoom(-0.2)" title="Zoom Out">➖</button>
            <button class="zoom-btn" onclick="resetZoomRotate()" title="Reset">🔄</button>
            <button class="zoom-btn" onclick="adjustZoom(0.2)" title="Zoom In">➕</button>
            <button class="zoom-btn" onclick="rotateImage()" title="Rotate" style="color:#f59e0b;">⟳</button>
            <button class="zoom-btn" id="btnSaveRotation" onclick="saveCurrentRotation()" title="Save Rotation Permanently to File" style="color:#10b981; font-weight:bold; margin-left: 4px;">💾</button>
          </div>
        `;
                applyTransform();
                attachMouseEvents();
                updateSaveRotationBtnState(); // 🟢 Initial load-il save button inactive aakkan
            }
        })
        .catch((err) => {
            viewer.innerHTML = `<div style="color:#ef4444; font-weight:bold; padding:20px; text-align:center;">Failed to load file.</div>`;
        });
}

// 🟢 4. Zoom & Rotation Logic
function adjustZoom(amount) {
    currentZoom += amount;
    if (currentZoom < 0.2) currentZoom = 0.2; // Min zoom
    if (currentZoom > 10) currentZoom = 10; // Max zoom
    applyTransform();
}

function rotateImage() {
    currentRotation += 90;
    if (currentRotation >= 360) currentRotation = 0;
    applyTransform();
    updateSaveRotationBtnState(); // 🟢 റൊട്ടേഷൻ അനുസരിച്ച് ബട്ടൺ സ്റ്റേറ്റ് അപ്ഡേറ്റ് ചെയ്യുന്നു
}

function resetZoomRotate() {
    currentZoom = 1;
    currentRotation = 0;
    posX = 0; // 🟢 Reset position X
    posY = 0; // 🟢 Reset position Y
    applyTransform();
    updateSaveRotationBtnState(); // 🟢 റീസെറ്റ് ചെയ്യുമ്പോൾ ബട്ടൺ ഇൻആക്ടീവ് ആക്കുന്നു
}

// 🟢 NEW: റൊട്ടേഷൻ ഉണ്ടെങ്കിൽ മാത്രം ബട്ടൺ ആക്ടീവ് ആക്കുന്ന ഫംഗ്ഷൻ
function updateSaveRotationBtnState() {
    const btn = document.getElementById('btnSaveRotation');
    if (!btn) return;

    // 🟢 0-o allenkil 360-nte multiples-o (original position) aanengil strictly inactive
    const isRotated = currentRotation % 360 !== 0;

    if (isRotated) {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        btn.style.pointerEvents = 'auto';
    } else {
        btn.disabled = true;
        btn.style.opacity = '0.3';
        btn.style.cursor = 'not-allowed';
        btn.style.pointerEvents = 'none';
    }
}

function applyTransform() {
    const content = document.getElementById('zoomContent');
    if (!content) return;

    // 1. Zoom (Scale) & Pan (Translate) കണ്ടെയ്നറിന് കൊടുക്കുന്നു
    content.style.transform = `translate(${posX}px, ${posY}px) scale(${currentZoom})`;

    // 2. Rotation ഓരോ പേജുകൾക്കും (Children) പ്രത്യേകം കൊടുക്കുന്നു
    const children = content.children;
    for (let i = 0; i < children.length; i++) {
        children[i].style.transform = `rotate(${currentRotation}deg)`;
        children[i].style.transition = 'transform 0.2s ease-out';

        // 90 ദിവ്രിയോ 270 ഡിഗ്രിയോ റൊട്ടേറ്റ് ചെയ്യുമ്പോൾ പേജുകൾ തമ്മിൽ കൂട്ടിമുട്ടാതിരിക്കാൻ ചെറിയ ഗ്യാപ്പ് കൊടുക്കുന്നു
        if (currentRotation % 180 !== 0) {
            children[i].style.margin = '10% 0';
        } else {
            children[i].style.margin = '0';
        }
    }
}
// 🟢 5. Mouse Wheel & Drag-to-Pan Events
function attachMouseEvents() {
    const wrapper = document.getElementById('imgWrapper');
    if (!wrapper) return;

    // Mouse Wheel to Zoom
    wrapper.onwheel = (e) => {
        e.preventDefault();
        if (e.deltaY < 0) {
            adjustZoom(0.2); // Scroll Up = Zoom In
        } else {
            adjustZoom(-0.2); // Scroll Down = Zoom Out
        }
    };

    // Drag to Pan using Translate X/Y
    wrapper.onmousedown = (e) => {
        e.preventDefault();
        isDragging = true;
        startX = e.clientX - posX;
        startY = e.clientY - posY;
        wrapper.style.cursor = 'grabbing';
    };

    wrapper.onmouseleave = () => {
        isDragging = false;
        wrapper.style.cursor = 'grab';
    };

    wrapper.onmouseup = () => {
        isDragging = false;
        wrapper.style.cursor = 'grab';
    };

    wrapper.onmousemove = (e) => {
        if (!isDragging) return;
        e.preventDefault();
        posX = e.clientX - startX;
        posY = e.clientY - startY;
        applyTransform();
    };
}

// 🟢 6. Keyboard Navigation (Left/Right Arrows)
document.addEventListener('keydown', (e) => {
    const inlineLogsheet = document.getElementById('inlineLogsheet');
    if (!inlineLogsheet || inlineLogsheet.style.display === 'none') return;

    // Ignore if typing in input/textarea on the grid
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        selectFileIndex(currentFileIndex + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        selectFileIndex(currentFileIndex - 1);
    }
});

async function generatePdfFromFiles(filesArray, pdfFilename, btnElement, originalBtnText) {
    if (!filesArray.length) {
        customAlert('No valid files selected for PDF.', 'Notice');
        return;
    }

    btnElement.disabled = true;
    btnElement.innerHTML = `Processing...`;
    window.pauseEntryRecordPoll = true; // 🟢 Pause background polling during parallel PDF download

    try {
        const pdfLibObj = window.PDFLib || (typeof PDFLib !== 'undefined' ? PDFLib : null);
        if (!pdfLibObj || !pdfLibObj.PDFDocument) {
            throw new Error('PDF-Lib library not loaded. Please verify /node_xlsx_scripts/pdf-lib.min.js');
        }

        const { PDFDocument } = pdfLibObj;
        const mergedPdf = await PDFDocument.create();
        const activeToken = localStorage.getItem('timesheetToken');
        const reqHeaders = { Authorization: 'Bearer ' + activeToken };

        // 🟢 Fetch and prepare files in parallel batches of 5 while preserving exact page order
        const CHUNK_SIZE = 5;
        for (let i = 0; i < filesArray.length; i += CHUNK_SIZE) {
            const chunk = filesArray.slice(i, i + CHUNK_SIZE);
            btnElement.innerHTML = `${Math.min(i + CHUNK_SIZE, filesArray.length)}/${filesArray.length}...`;

            const fetchedItems = await Promise.all(
                chunk.map(async (file) => {
                    try {
                        const res = await fetch(
                            `/timesheet/api/logsheets/file?path=${encodeURIComponent(file.filename)}`,
                            { headers: reqHeaders },
                        );
                        if (!res.ok) return null;
                        const blob = await res.blob();

                        if (file.mime && file.mime.includes('pdf')) {
                            const arrayBuffer = await blob.arrayBuffer();
                            return { type: 'pdf', arrayBuffer };
                        } else {
                            const bitmap = await createImageBitmap(blob, {
                                imageOrientation: 'from-image',
                            });
                            const canvas = document.createElement('canvas');
                            canvas.width = bitmap.width;
                            canvas.height = bitmap.height;
                            canvas.getContext('2d').drawImage(bitmap, 0, 0);
                            const cleanDataUrl = canvas.toDataURL('image/jpeg', 0.92);
                            return { type: 'img', cleanDataUrl };
                        }
                    } catch (err) {
                        return null;
                    }
                }),
            );

            for (const item of fetchedItems) {
                if (!item) continue;
                if (item.type === 'pdf') {
                    const existingPdf = await PDFDocument.load(item.arrayBuffer);
                    const copiedPages = await mergedPdf.copyPages(existingPdf, existingPdf.getPageIndices());
                    copiedPages.forEach((page) => mergedPdf.addPage(page));
                } else if (item.type === 'img') {
                    const embeddedImage = await mergedPdf.embedJpg(item.cleanDataUrl);
                    const page = mergedPdf.addPage([embeddedImage.width, embeddedImage.height]);
                    page.drawImage(embeddedImage, {
                        x: 0,
                        y: 0,
                        width: embeddedImage.width,
                        height: embeddedImage.height,
                    });
                }
            }
        }

        const pdfBytes = await mergedPdf.save();
        const blobOutput = new Blob([pdfBytes], { type: 'application/pdf' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blobOutput);
        link.download = pdfFilename;
        link.click();
    } catch (e) {
        console.error('PDF Merge Error:', e);
        customAlert('Failed to generate combined PDF.', 'Error');
    } finally {
        window.pauseEntryRecordPoll = false; // 🟢 Resume background polling immediately
        btnElement.disabled = false;
        btnElement.innerHTML = originalBtnText;
    }
}

// ✅ 1. Download ALL as PDF
async function downloadAllAsPdf() {
    const btn = document.getElementById('btnDownloadPdf');
    const imageFiles = logsheetFiles.filter(
        (f) => f.mime && (f.mime.includes('image') || f.mime.includes('pdf')) && f.size > 0,
    );

    const plate = document
        .getElementById('logsheetTitle')
        .innerText.split('|')[0]
        .replace('Logsheets - ', '')
        .replace(/[^a-zA-Z0-9 ]/g, '')
        .trim();
    await generatePdfFromFiles(imageFiles, `${plate}.pdf`, btn, 'PDF');
}

// ✅ 2. Download SELECTED as PDF
async function downloadSelectedAsPdf() {
    const btn = document.getElementById('btnDownloadSelected');
    const checkboxes = document.querySelectorAll('.ls-checkbox');
    const selectedFiles = [];

    checkboxes.forEach((cb, index) => {
        if (
            cb.checked &&
            logsheetFiles[index].mime &&
            (logsheetFiles[index].mime.includes('image') || logsheetFiles[index].mime.includes('pdf')) &&
            logsheetFiles[index].size > 0
        ) {
            selectedFiles.push(logsheetFiles[index]);
        }
    });

    if (selectedFiles.length === 0) {
        customAlert('Please select at least one valid image file first.', 'Notice');
        return;
    }

    const plate = document
        .getElementById('logsheetTitle')
        .innerText.split('|')[0]
        .replace('Logsheets - ', '')
        .replace(/[^a-zA-Z0-9 ]/g, '')
        .trim();
    await generatePdfFromFiles(selectedFiles, `${plate}.pdf`, btn, '📑 Selected');
}

// ✅ 3. Copy CURRENT Logsheet as High-Quality Image to Clipboard
async function copyCurrentLogsheetToClipboard() {
    if (currentFileIndex === -1 || !logsheetFiles[currentFileIndex]) {
        customAlert('No logsheet is currently being viewed.', 'Notice');
        return;
    }

    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        customAlert('Clipboard image copy requires HTTPS or localhost in your browser.', 'Unsupported Browser');
        return;
    }

    const file = logsheetFiles[currentFileIndex];
    const btn = document.getElementById('btnCopyCurrentImage');
    btn.disabled = true;
    btn.innerText = '⏳';

    try {
        const activeToken = localStorage.getItem('timesheetToken');
        const res = await fetch(`/timesheet/api/logsheets/file?path=${encodeURIComponent(file.filename)}`, {
            headers: { Authorization: 'Bearer ' + activeToken },
        });

        if (!res.ok) throw new Error('Fetch failed');
        const blob = await res.blob();

        let sourceCanvas = null;

        if (file.mime && file.mime.includes('pdf')) {
            // Render PDF page at high resolution (scale 2.5x) for crisp clipboard image
            const arrayBuffer = await blob.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
            const page = await pdf.getPage(1);
            const viewport = page.getViewport({ scale: 2.5 });

            sourceCanvas = document.createElement('canvas');
            sourceCanvas.width = viewport.width;
            sourceCanvas.height = viewport.height;
            const ctx = sourceCanvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, sourceCanvas.width, sourceCanvas.height);
            await page.render({ canvasContext: ctx, viewport: viewport }).promise;
        } else {
            // Load full-resolution original image respecting EXIF orientation
            const bitmap = await createImageBitmap(blob, {
                imageOrientation: 'from-image',
            });
            sourceCanvas = document.createElement('canvas');
            sourceCanvas.width = bitmap.width;
            sourceCanvas.height = bitmap.height;
            const ctx = sourceCanvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
        }

        // Apply current visual rotation if the user rotated the image in viewer
        const angle = ((currentRotation % 360) + 360) % 360;
        let finalCanvas = sourceCanvas;

        if (angle !== 0) {
            finalCanvas = document.createElement('canvas');
            const rCtx = finalCanvas.getContext('2d');
            if (angle === 90 || angle === 270) {
                finalCanvas.width = sourceCanvas.height;
                finalCanvas.height = sourceCanvas.width;
            } else {
                finalCanvas.width = sourceCanvas.width;
                finalCanvas.height = sourceCanvas.height;
            }
            rCtx.translate(finalCanvas.width / 2, finalCanvas.height / 2);
            rCtx.rotate((angle * Math.PI) / 180);
            rCtx.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);
        }

        // Convert canvas to lossless high-quality PNG Blob for system clipboard
        const pngBlob = await new Promise((resolve) => finalCanvas.toBlob(resolve, 'image/png', 1.0));

        if (!pngBlob) throw new Error('Failed to encode PNG image');

        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);

        btn.innerText = '✅';
        Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'success',
            title: 'High-quality image copied to clipboard! 📋',
            showConfirmButton: false,
            timer: 1800,
        });
    } catch (error) {
        console.error('Clipboard Copy Error:', error);
        customAlert('Failed to copy image to clipboard. Ensure you are using HTTPS.', 'Error');
    } finally {
        btn.disabled = false;
        setTimeout(() => {
            if (btn) btn.innerText = '📋';
        }, 1200);
    }
}

// ==========================================
// 🟢 CONTEXT MENU & LOGSHEET TOOLS LOGIC
// ==========================================
let contextSelectedFileIndex = -1;

function openContextMenuForFile(e, index) {
    contextSelectedFileIndex = index;
    const menu = document.getElementById('lsContextMenu');
    const extractBtn = document.getElementById('ctxExtractPdfBtn');
    if (!menu) return;

    const file = logsheetFiles[index];
    const isPdf = file && (file.mime.includes('pdf') || file.basename.toLowerCase().endsWith('.pdf'));

    if (isPdf) {
        extractBtn.style.display = 'flex';
    } else {
        extractBtn.style.display = 'none';
    }

    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    menu.style.display = 'block';
}

// Close Context menu on outside click
document.addEventListener('click', () => {
    const menu = document.getElementById('lsContextMenu');
    if (menu) menu.style.display = 'none';
});

// 🟢 1. TRIGGER RENAME
async function triggerFileRename() {
    const menu = document.getElementById('lsContextMenu');
    if (menu) menu.style.display = 'none';

    if (contextSelectedFileIndex === -1 || !logsheetFiles[contextSelectedFileIndex]) return;
    const file = logsheetFiles[contextSelectedFileIndex];

    const currentExt = file.basename.substring(file.basename.lastIndexOf('.'));
    const baseWithoutExt = file.basename.substring(0, file.basename.lastIndexOf('.'));

    const newName = await customPrompt(`Rename file "${file.basename}":`, false, 'Rename File');
    if (!newName || newName.trim() === '' || newName.trim() === baseWithoutExt) return;

    try {
        const activeToken = localStorage.getItem('timesheetToken');
        const res = await fetch('/timesheet/api/logsheets/rename-file', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + activeToken,
            },
            body: JSON.stringify({ oldPath: file.filename, newName: newName.trim() }),
        });
        const data = await res.json();
        if (data.success) {
            // 🟢 SILENT RENAME: ലിസ്റ്റോ വ്യൂവറോ റീലോഡ് ചെയ്യാതെ ആ ഫയലിന്റെ പേര് മാത്രം UI-ൽ അപ്ഡേറ്റ് ചെയ്യുന്നു
            const newBaseName = data.newBaseName || newName.trim() + currentExt;
            const newFullPath = data.newPath || file.filename.replace(file.basename, newBaseName);

            // 1. മെമ്മറിയിലെ ഫയൽ ഡാറ്റ അപ്ഡേറ്റ് ചെയ്യുന്നു
            file.basename = newBaseName;
            file.filename = newFullPath;

            // 2. സൈഡ്‌ബാറിലെ DOM element clean aayi sync cheyyunnu
            const targetIndex = contextSelectedFileIndex;
            const fileRow = document.getElementById(`ls-file-${targetIndex}`);
            if (fileRow) {
                const spanEl = fileRow.querySelector('span');
                if (spanEl) {
                    spanEl.innerText = newBaseName;
                    spanEl.title = newBaseName;
                }
            }

            // 3. Title text-il ithu thanne open aayi irikkukayaanenkil peru sync cheyyunnu
            if (currentFileIndex === targetIndex) {
                const openImg = document.querySelector('#zoomContent img');
                if (openImg) openImg.alt = newBaseName;
            }

            // 4. വിജയകരമായ കാര്യം ചെറിയൊരു ടോസ്റ്റ് ആയി കാണിക്കുന്നു
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'success',
                title: 'Renamed silently! ✓',
                showConfirmButton: false,
                timer: 1800,
            });
        } else {
            await customAlert(data.message || 'Failed to rename file', 'Error');
        }
    } catch (err) {
        await customAlert('Network error while renaming', 'Error');
    }
}

// 🟢 2. TRIGGER EXTRACT PDF TO IMAGES
async function triggerExtractPdf() {
    const menu = document.getElementById('lsContextMenu');
    if (menu) menu.style.display = 'none';

    if (contextSelectedFileIndex === -1 || !logsheetFiles[contextSelectedFileIndex]) return;
    const file = logsheetFiles[contextSelectedFileIndex];

    // SweetAlert confirmation
    const confirmResult = await Swal.fire({
        title: 'Extract Images?',
        html: `Extract all pages of <b>${file.basename}</b> as high-quality images?<br><br><small style="color:#64748b;">The original PDF will be moved safely to the <b>Temp/</b> folder.</small>`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#0284c7',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, Extract',
    });

    if (!confirmResult.isConfirmed) return;

    Swal.fire({
        title: 'Extracting Images...',
        html: `
            <div id="extractProgressMsg" style="font-size:0.9rem; color:#475569; margin-bottom:10px;">
                Starting extraction...
            </div>
            <div style="width:100%; background:#e2e8f0; border-radius:999px; height:10px; overflow:hidden;">
                <div id="extractProgressBar" style="width:5%; height:100%; background:#0284c7; transition:width 0.2s ease;"></div>
            </div>
            <div id="extractProgressPct" style="font-size:0.8rem; font-weight:700; color:#0284c7; margin-top:6px;">5%</div>
        `,
        allowOutsideClick: false,
        showConfirmButton: false,
    });

    const updateProgressUI = (pct, msg) => {
        const bar = document.getElementById('extractProgressBar');
        const pctEl = document.getElementById('extractProgressPct');
        const msgEl = document.getElementById('extractProgressMsg');
        if (bar && typeof pct === 'number') bar.style.width = `${pct}%`;
        if (pctEl && typeof pct === 'number') pctEl.textContent = `${pct}%`;
        if (msgEl && msg) msgEl.textContent = msg;
    };

    try {
        const activeToken = localStorage.getItem('timesheetToken');
        const res = await fetch('/timesheet/api/logsheets/extract-pdf', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + activeToken,
            },
            body: JSON.stringify({ filePath: file.filename }),
        });

        let finalData = null;
        const contentType = res.headers.get('content-type') || '';

        if (contentType.includes('application/x-ndjson') && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const evt = JSON.parse(line);
                    if (typeof evt.percent === 'number' || evt.message) {
                        updateProgressUI(evt.percent, evt.message);
                    }
                    if (evt.phase === 'done' || evt.phase === 'error') {
                        finalData = evt;
                    }
                }
            }
            if (buffer.trim()) {
                const evt = JSON.parse(buffer);
                if (evt.phase === 'done' || evt.phase === 'error') finalData = evt;
            }
        } else {
            finalData = await res.json();
        }

        Swal.close();

        if (finalData && finalData.success) {
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'success',
                title: finalData.message,
                showConfirmButton: false,
                timer: 3000,
            });
            await openLogsheetViewer();
        } else {
            await customAlert((finalData && finalData.message) || 'Failed to extract images', 'Error');
        }
    } catch (err) {
        Swal.close();
        await customAlert('Connection failed during extraction', 'Error');
    }
}

// 🟢 3. SAVE CURRENT ROTATION PERMANENTLY
// 🟢 3. SAVE CURRENT ROTATION SILENTLY (Zero Page Reload)
async function saveCurrentRotation() {
    if (currentFileIndex === -1 || !logsheetFiles[currentFileIndex]) return;
    const file = logsheetFiles[currentFileIndex];

    // റൊട്ടേഷൻ ചെയ്തിട്ടില്ലെങ്കിൽ സേവ് ചെയ്യേണ്ടതില്ല
    if (currentRotation === 0) {
        Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'info',
            title: 'Rotate the image (⟳) before saving.',
            showConfirmButton: false,
            timer: 2000,
        });
        return;
    }

    const btn = document.getElementById('btnSaveRotation');
    if (btn) {
        btn.disabled = true;
        btn.innerText = '⏳';
    }
    window.pauseEntryRecordPoll = true; // 🟢 Pause background polling during rotation save

    try {
        const activeToken = localStorage.getItem('timesheetToken');
        const res = await fetch('/timesheet/api/logsheets/rotate-file', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + activeToken,
            },
            body: JSON.stringify({
                filePath: file.filename,
                rotation: currentRotation,
            }),
        });
        const data = await res.json();

        if (data.success) {
            // 🟢 TRUE SILENT ROTATE SAVE: Veendum image network vazhi download aakki loading kanikkenda aavashyamilla!
            // Server-il already rotate aayi save aayi. Frontend-il current visual rotation zero reset cheythu button disable cheythal mathi.
            currentRotation = 0;
            updateSaveRotationBtnState();

            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'success',
                title: 'Saved silently! ✓',
                showConfirmButton: false,
                timer: 1500,
            });
        } else {
            await customAlert(data.message || 'Failed to save rotation', 'Error');
        }
    } catch (err) {
        console.error('Save Rotation Error:', err);
        await customAlert('Network error while saving rotation', 'Error');
    } finally {
        window.pauseEntryRecordPoll = false; // 🟢 Resume background polling
        if (btn) {
            btn.innerText = '💾';
            updateSaveRotationBtnState();
        }
    }
}
