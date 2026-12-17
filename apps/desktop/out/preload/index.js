let electron = require("electron");
// ../../packages/shared/src/index.ts
/** Canais IPC permitidos (lista fechada; o preload só expõe estes). */
var IPC_CHANNELS = {
	connectionsList: "ivm:connections:list",
	connectionsCreate: "ivm:connections:create",
	connectionsUpdate: "ivm:connections:update",
	connectionsDelete: "ivm:connections:delete",
	connectionsTest: "ivm:connections:test",
	inventoryGet: "ivm:inventory:get",
	dashboardGet: "ivm:dashboard:get",
	certificateProbe: "ivm:certificate:probe",
	certificateTrust: "ivm:certificate:trust",
	vmPower: "ivm:vm:power",
	snapshotsList: "ivm:snapshots:list",
	snapshotsCreate: "ivm:snapshots:create",
	snapshotsRevert: "ivm:snapshots:revert",
	snapshotsDelete: "ivm:snapshots:delete",
	vmDetails: "ivm:vm:details",
	vmEdit: "ivm:vm:edit",
	vmEditOptions: "ivm:vm:editOptions",
	vmDeviceOptions: "ivm:vm:deviceOptions",
	consoleOpen: "ivm:console:open",
	sshProfilesList: "ivm:ssh:list",
	sshProfileCreate: "ivm:ssh:create",
	sshProfileUpdate: "ivm:ssh:update",
	sshProfileDelete: "ivm:ssh:delete",
	sshHostKeyProbe: "ivm:ssh:probe",
	sshHostKeyTrust: "ivm:ssh:trust",
	sshOpen: "ivm:ssh:open",
	sshCredentialsList: "ivm:ssh:credentials:list",
	sshCredentialCreate: "ivm:ssh:credentials:create",
	sshCredentialUpdate: "ivm:ssh:credentials:update",
	sshCredentialDelete: "ivm:ssh:credentials:delete",
	sftpOpen: "ivm:sftp:open",
	sftpList: "ivm:sftp:list",
	sftpMkdir: "ivm:sftp:mkdir",
	sftpRename: "ivm:sftp:rename",
	sftpDelete: "ivm:sftp:delete",
	sftpUpload: "ivm:sftp:upload",
	sftpUploadDropped: "ivm:sftp:uploadDropped",
	sftpOpenFile: "ivm:sftp:openFile",
	sftpDownload: "ivm:sftp:download",
	sftpDownloadMany: "ivm:sftp:downloadMany",
	sftpClose: "ivm:sftp:close",
	clipboardRead: "ivm:clipboard:read",
	clipboardWrite: "ivm:clipboard:write"
};
/** Mensagens sem resposta (renderer → main) e eventos (main → renderer): listas fechadas, como os canais invoke. */
var IPC_SEND = {
	consoleSend: "ivm:console:send",
	consoleClose: "ivm:console:close",
	sshWrite: "ivm:ssh:write",
	sshResize: "ivm:ssh:resize",
	sshClose: "ivm:ssh:close",
	sftpDragOut: "ivm:sftp:dragOut"
};
var IPC_EVENTS = {
	consoleData: "ivm:console:data",
	consoleState: "ivm:console:state",
	sshData: "ivm:ssh:data",
	sshState: "ivm:ssh:state",
	sftpProgress: "ivm:sftp:progress",
	sftpDragError: "ivm:sftp:dragError",
	sftpDragDone: "ivm:sftp:dragDone"
};
// src/preload/index.ts
var invoke = (channel, payload) => electron.ipcRenderer.invoke(channel, payload);
electron.contextBridge.exposeInMainWorld("ivm", {
	listConnections: () => invoke(IPC_CHANNELS.connectionsList),
	createConnection: (req) => invoke(IPC_CHANNELS.connectionsCreate, req),
	updateConnection: (req) => invoke(IPC_CHANNELS.connectionsUpdate, req),
	deleteConnection: (id) => invoke(IPC_CHANNELS.connectionsDelete, id),
	testConnection: (id) => invoke(IPC_CHANNELS.connectionsTest, id),
	getInventory: () => invoke(IPC_CHANNELS.inventoryGet),
	getDashboard: () => invoke(IPC_CHANNELS.dashboardGet),
	probeCertificate: (id) => invoke(IPC_CHANNELS.certificateProbe, id),
	trustCertificate: (req) => invoke(IPC_CHANNELS.certificateTrust, req),
	powerAction: (req) => invoke(IPC_CHANNELS.vmPower, req),
	getVmDetails: (req) => invoke(IPC_CHANNELS.vmDetails, req),
	openConsole: (req) => invoke(IPC_CHANNELS.consoleOpen, req),
	sendConsole: (id, data) => electron.ipcRenderer.send(IPC_SEND.consoleSend, id, data),
	closeConsole: (id) => electron.ipcRenderer.send(IPC_SEND.consoleClose, id),
	onConsoleEvent: (cb) => {
		const data = (_e, id, d) => cb({
			id,
			type: "data",
			data: d
		});
		const state = (_e, id, s) => cb({
			id,
			type: "closed",
			reason: s.reason ?? ""
		});
		electron.ipcRenderer.on(IPC_EVENTS.consoleData, data);
		electron.ipcRenderer.on(IPC_EVENTS.consoleState, state);
		return () => {
			electron.ipcRenderer.removeListener(IPC_EVENTS.consoleData, data);
			electron.ipcRenderer.removeListener(IPC_EVENTS.consoleState, state);
		};
	},
	listSshProfiles: () => invoke(IPC_CHANNELS.sshProfilesList),
	createSshProfile: (req) => invoke(IPC_CHANNELS.sshProfileCreate, req),
	updateSshProfile: (req) => invoke(IPC_CHANNELS.sshProfileUpdate, req),
	deleteSshProfile: (id) => invoke(IPC_CHANNELS.sshProfileDelete, id),
	probeSshHostKey: (id) => invoke(IPC_CHANNELS.sshHostKeyProbe, id),
	trustSshHostKey: (req) => invoke(IPC_CHANNELS.sshHostKeyTrust, req),
	openSsh: (req) => invoke(IPC_CHANNELS.sshOpen, req),
	listSshCredentials: () => invoke(IPC_CHANNELS.sshCredentialsList),
	createSshCredential: (req) => invoke(IPC_CHANNELS.sshCredentialCreate, req),
	updateSshCredential: (req) => invoke(IPC_CHANNELS.sshCredentialUpdate, req),
	deleteSshCredential: (id) => invoke(IPC_CHANNELS.sshCredentialDelete, id),
	openSftp: (req) => invoke(IPC_CHANNELS.sftpOpen, req),
	listSftp: (req) => invoke(IPC_CHANNELS.sftpList, req),
	mkdirSftp: (req) => invoke(IPC_CHANNELS.sftpMkdir, req),
	renameSftp: (req) => invoke(IPC_CHANNELS.sftpRename, req),
	deleteSftp: (req) => invoke(IPC_CHANNELS.sftpDelete, req),
	uploadSftp: (req) => invoke(IPC_CHANNELS.sftpUpload, req),
	uploadSftpDropped: (req) => invoke(IPC_CHANNELS.sftpUploadDropped, {
		sessionId: req.sessionId,
		path: req.path,
		files: req.files.map((file) => electron.webUtils.getPathForFile(file))
	}),
	openSftpFile: (req) => invoke(IPC_CHANNELS.sftpOpenFile, req),
	startSftpDrag: (req) => electron.ipcRenderer.send(IPC_SEND.sftpDragOut, req.sessionId, req.paths),
	onSftpDragError: (cb) => {
		const listener = (_event, error) => cb(error);
		electron.ipcRenderer.on(IPC_EVENTS.sftpDragError, listener);
		return () => electron.ipcRenderer.removeListener(IPC_EVENTS.sftpDragError, listener);
	},
	onSftpDragDone: (cb) => {
		const listener = (_event, sessionId) => cb(sessionId);
		electron.ipcRenderer.on(IPC_EVENTS.sftpDragDone, listener);
		return () => electron.ipcRenderer.removeListener(IPC_EVENTS.sftpDragDone, listener);
	},
	downloadSftp: (req) => invoke(IPC_CHANNELS.sftpDownload, req),
	downloadSftpMany: (req) => invoke(IPC_CHANNELS.sftpDownloadMany, req),
	closeSftp: (id) => invoke(IPC_CHANNELS.sftpClose, id),
	onSftpProgress: (cb) => {
		const listener = (_event, progress) => cb(progress);
		electron.ipcRenderer.on(IPC_EVENTS.sftpProgress, listener);
		return () => electron.ipcRenderer.removeListener(IPC_EVENTS.sftpProgress, listener);
	},
	writeSsh: (id, data) => electron.ipcRenderer.send(IPC_SEND.sshWrite, id, data),
	resizeSsh: (id, cols, rows) => electron.ipcRenderer.send(IPC_SEND.sshResize, id, cols, rows),
	closeSsh: (id) => electron.ipcRenderer.send(IPC_SEND.sshClose, id),
	onSshEvent: (cb) => {
		const data = (_e, id, d) => cb({
			id,
			type: "data",
			data: d
		});
		const state = (_e, id, s) => cb({
			id,
			type: "closed",
			reason: s.reason ?? ""
		});
		electron.ipcRenderer.on(IPC_EVENTS.sshData, data);
		electron.ipcRenderer.on(IPC_EVENTS.sshState, state);
		return () => {
			electron.ipcRenderer.removeListener(IPC_EVENTS.sshData, data);
			electron.ipcRenderer.removeListener(IPC_EVENTS.sshState, state);
		};
	},
	readClipboard: () => invoke(IPC_CHANNELS.clipboardRead),
	writeClipboard: (text) => invoke(IPC_CHANNELS.clipboardWrite, text),
	getVmDeviceOptions: (req) => invoke(IPC_CHANNELS.vmDeviceOptions, req),
	getVmEditOptions: (req) => invoke(IPC_CHANNELS.vmEditOptions, req),
	editVm: (req) => invoke(IPC_CHANNELS.vmEdit, req),
	listSnapshots: (req) => invoke(IPC_CHANNELS.snapshotsList, req),
	createSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsCreate, req),
	revertSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsRevert, req),
	deleteSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsDelete, req)
});
