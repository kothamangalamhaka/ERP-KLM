function getToken() {
    return localStorage.getItem('eq_token');
}

function isAdminSession() {
    let user = null;
    try {
        user = JSON.parse(localStorage.getItem('eq_user') || 'null');
    } catch (err) {
        user = null;
    }
    const role = String(user?.role || '')
        .trim()
        .toLowerCase()
        .replace(/[_\s-]/g, '');
    return Boolean(getToken() && ['admin', 'superadmin'].includes(role));
}

// Session invalid aayaal redirect cheyyaathe login modal vendum kaanikkum
function lockScreen() {
    const modal = document.getElementById('superAdminModal');
    const container = document.getElementById('mainContainer');
    if (modal) modal.style.display = 'flex';
    if (container) container.style.display = 'none';
}

function getAuthHeaders() {
    const token = getToken();
    return {
        Authorization: token ? 'Bearer ' + token : '',
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
    };
}

function handleAdminAccessFailure(res) {
    if (res.status === 401) {
        localStorage.removeItem('eq_token');
        localStorage.removeItem('eq_user');
        lockScreen();
        return true;
    }
    if (res.status === 403) {
        window.location.replace('../Dashboard.html');
        return true;
    }
    return false;
}

document.addEventListener('DOMContentLoaded', () => {
    if (!isAdminSession()) return; // modal തന്നെ കാണിക്കും, redirect ഇല്ല
    loadAllUsers();
});

async function loadAllUsers() {
    try {
        const res = await fetch('/api/own-equipment/admin/all-users', {
            headers: getAuthHeaders(),
        });

        if (handleAdminAccessFailure(res)) return;
        if (!res.ok) {
            alert('Failed to load users.');
            return;
        }

        const users = await res.json();
        const tbody = document.getElementById('userTable');

        if (!tbody) return;
        tbody.innerHTML = '';

        if (!users || users.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;">No users found.</td></tr>`;
            return;
        }

        users.forEach((u) => {
            let actions = '';

            if (u.id === 1) {
                actions = '<span style="color:gray; font-weight:bold;">Primary Admin (No Actions)</span>';
            } else {
                if (u.role === 'super_admin') {
                    actions += `<button style="background:#f39c12; color:white; border:none; padding:6px 12px; cursor:pointer; border-radius:4px; margin-right:5px;" onclick="demoteUser(${u.id})">Remove Admin</button>`;
                } else {
                    if (u.status === 'pending') {
                        actions += `<button class="btn-approve" onclick="updateStatus(${u.id}, 'approved')">Approve</button>`;
                        actions += `<button class="btn-reject" onclick="updateStatus(${u.id}, 'rejected')">Reject</button>`;
                    } else if (u.status === 'approved') {
                        actions += `<button class="btn-reject" onclick="updateStatus(${u.id}, 'suspended')">Suspend</button>`;
                    } else {
                        actions += `<button class="btn-approve" onclick="updateStatus(${u.id}, 'approved')">Approve</button>`;
                    }

                    actions += `<button style="background:#2980b9; color:white; border:none; padding:6px 12px; cursor:pointer; border-radius:4px; margin-right:5px;" onclick="makeSuperAdmin(${u.id})">Make Admin</button>`;
                }

                actions += `<button class="btn-delete" onclick="deleteUser(${u.id})">Delete</button>`;
            }

            let statusColor = 'black';
            if (u.status === 'approved') statusColor = 'green';
            if (u.status === 'pending') statusColor = 'orange';
            if (u.status === 'suspended' || u.status === 'rejected') statusColor = 'red';

            tbody.innerHTML += `
                <tr>
                    <td>${u.id}</td>
                    <td><b>${u.username}</b></td>
                    <td style="text-transform: capitalize;">${u.role ? u.role.replace('_', ' ') : 'N/A'}</td>
                    <td><span style="color:${statusColor}; font-weight:bold; text-transform:capitalize;">${u.status}</span></td>
                    <td>${actions}</td>
                </tr>
            `;
        });
    } catch (err) {
        console.error('Error fetching users:', err);
    }
}

async function updateStatus(id, status) {
    try {
        const res = await fetch('/api/own-equipment/admin/update-status', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ id, status }),
        });

        if (handleAdminAccessFailure(res)) return;

        if (res.ok) {
            loadAllUsers();
        } else {
            alert('Failed to update status.');
        }
    } catch (err) {
        console.error('Error updating status:', err);
        alert('Network error: Failed to update status.');
    }
}

async function makeSuperAdmin(id) {
    if (!confirm('Are you sure you want to promote this user to Super Admin?')) return;

    try {
        const res = await fetch('/api/own-equipment/admin/make-super-admin', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ id }),
        });

        if (handleAdminAccessFailure(res)) return;

        if (res.ok) {
            loadAllUsers();
        } else {
            alert('Failed to promote user.');
        }
    } catch (err) {
        console.error('Error promoting user:', err);
        alert('Network error: Failed to promote user.');
    }
}

async function demoteUser(id) {
    if (!confirm('Are you sure you want to remove Super Admin rights from this user?')) return;

    try {
        const res = await fetch('/api/own-equipment/admin/demote-user', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ id }),
        });

        if (handleAdminAccessFailure(res)) return;

        if (res.ok) {
            loadAllUsers();
        } else {
            alert('Failed to remove admin rights.');
        }
    } catch (err) {
        console.error('Error demoting user:', err);
        alert('Network error: Failed to remove admin rights.');
    }
}

async function deleteUser(id) {
    if (!confirm('Are you sure you want to delete this user? This action cannot be undone.')) return;

    try {
        const res = await fetch(`/api/own-equipment/admin/delete-user/${id}`, {
            method: 'DELETE',
            headers: getAuthHeaders(),
        });

        if (handleAdminAccessFailure(res)) return;

        if (res.ok) {
            loadAllUsers();
        } else {
            alert('Failed to delete user.');
        }
    } catch (err) {
        console.error('Error deleting user:', err);
    }
}

function logout() {
    localStorage.removeItem('eq_token');
    localStorage.removeItem('eq_user');
    window.location.replace('../');
}
